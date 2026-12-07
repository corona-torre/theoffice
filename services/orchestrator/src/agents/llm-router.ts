import { getAgentConfig, calculateCost } from '../config/loader';

export interface LLMResponse {
    content: string;
    model: string;
    tokens_input: number;
    tokens_output: number;
    cost_usd: number;
    duration_ms: number;
    continuations?: number;
    key_suffix?: string;  // last 4 chars of API key used (for debug)
}

interface AnthropicMessage {
    role: string;
    content: string;
}

// ── API Key Pool ───────────────────────────────────────────────────────────────

interface PooledKey {
    key: string;
    rateLimitedUntil: number;   // epoch ms — 0 means available
    requestCount: number;
    errorCount: number;
}

/**
 * Manages a pool of API keys for a single provider.
 * Reads keys from env: PREFIX, PREFIX_2, PREFIX_3 ... PREFIX_10.
 * On 429, marks the used key as rate-limited for a cooldown period.
 * Automatically rotates to the next available key.
 */
class ApiKeyPool {
    private keys: PooledKey[];
    private cursor = 0;

    constructor(envPrefix: string) {
        const raw: string[] = [];
        const base = process.env[envPrefix];
        if (base) raw.push(base);
        for (let i = 2; i <= 10; i++) {
            const k = process.env[`${envPrefix}_${i}`];
            if (k) raw.push(k);
        }
        this.keys = raw.map(k => ({ key: k, rateLimitedUntil: 0, requestCount: 0, errorCount: 0 }));
        if (this.keys.length > 1) {
            console.log(`[KeyPool] ${envPrefix}: ${this.keys.length} keys loaded`);
        }
    }

    get hasKeys(): boolean { return this.keys.length > 0; }
    get count(): number { return this.keys.length; }

    /**
     * Pick the best available key (round-robin among non-rate-limited keys).
     * If all keys are rate-limited, returns the soonest-expiring one (caller will wait).
     */
    pick(): PooledKey {
        if (!this.keys.length) throw new Error('No API keys configured');
        const now = Date.now();
        const available = this.keys.filter(k => k.rateLimitedUntil <= now);
        const pool = available.length ? available : this.keys;
        // Round-robin
        const entry = pool[this.cursor % pool.length];
        this.cursor = (this.cursor + 1) % pool.length;
        return entry;
    }

    markRateLimited(key: string, retryAfterMs = 60_000): void {
        const entry = this.keys.find(k => k.key === key);
        if (entry) {
            entry.rateLimitedUntil = Date.now() + retryAfterMs;
            entry.errorCount++;
            console.warn(`[KeyPool] Key ...${key.slice(-4)} rate-limited for ${Math.ceil(retryAfterMs / 1000)}s`);
        }
    }

    markSuccess(key: string): void {
        const entry = this.keys.find(k => k.key === key);
        if (entry) entry.requestCount++;
    }

    markError(key: string): void {
        const entry = this.keys.find(k => k.key === key);
        if (entry) entry.errorCount++;
    }

    getStats(): Array<{ suffix: string; requests: number; errors: number; rateLimitedSec: number }> {
        const now = Date.now();
        return this.keys.map(k => ({
            suffix: `...${k.key.slice(-4)}`,
            requests: k.requestCount,
            errors: k.errorCount,
            rateLimitedSec: k.rateLimitedUntil > now ? Math.ceil((k.rateLimitedUntil - now) / 1000) : 0,
        }));
    }
}

// Singleton pools — shared across all concurrent LLM calls
const anthropicPool = new ApiKeyPool('ANTHROPIC_API_KEY');
const openaiPool    = new ApiKeyPool('OPENAI_API_KEY');
const deepseekPool  = new ApiKeyPool('DEEPSEEK_API_KEY');

/** Expose pool stats for the health endpoint */
export function getLLMPoolStats(): Record<string, unknown> {
    return {
        anthropic: { keys: anthropicPool.count, stats: anthropicPool.getStats() },
        openai:    { keys: openaiPool.count,    stats: openaiPool.getStats() },
        deepseek:  { keys: deepseekPool.count,  stats: deepseekPool.getStats() },
    };
}

// ── Retry helpers ─────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Returns true for errors that should be retried (rate limit, server error, timeout) */
function isRetryable(err: Error): boolean {
    const msg = err.message.toLowerCase();
    return (
        msg.includes('429') ||
        msg.includes('rate limit') ||
        msg.includes('overloaded') ||
        msg.includes('503') ||
        msg.includes('502') ||
        msg.includes('timeout') ||
        msg.includes('econnreset') ||
        msg.includes('enotfound') ||
        msg.includes('fetch failed')
    );
}

/** Extract retry-after header value in ms, if present in the error message */
function parseRetryAfter(err: Error): number | null {
    const match = err.message.match(/retry.?after[:\s]+(\d+)/i);
    return match ? parseInt(match[1], 10) * 1000 : null;
}

/** Call fn up to maxAttempts times with exponential backoff. */
async function withRetry<T>(
    fn: () => Promise<T>,
    maxAttempts = 3,
    label = '',
): Promise<T> {
    let lastErr: Error = new Error('Unknown');
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fn();
        } catch (err) {
            lastErr = err as Error;
            if (!isRetryable(lastErr) || attempt === maxAttempts) throw lastErr;
            const retryAfter = parseRetryAfter(lastErr);
            const backoff = retryAfter ?? Math.min(Math.pow(2, attempt - 1) * 1500, 30_000);
            console.warn(`[LLM Retry] ${label} attempt ${attempt}/${maxAttempts} failed: ${lastErr.message}. Retrying in ${backoff}ms`);
            await sleep(backoff);
        }
    }
    throw lastErr;
}

// ── Context window limits ─────────────────────────────────────────────────────

const CONTEXT_LIMITS: Record<string, number> = {
    deepseek: 131_072,
    // Anthropic / OpenAI are large enough that truncation is rarely needed
};
const TOKEN_SAFETY_BUFFER = 1_500;

/** Rough token estimator: 1 token ≈ 4 characters */
function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}

/**
 * Trim the conversation history so that
 *   estimateTokens(systemPrompt + messages) + maxTokens ≤ contextLimit
 *
 * Strategy: always keep the LAST message (current user prompt).
 * Walk backwards through history and add messages until budget runs out.
 * If the last message alone is too long, hard-truncate its content.
 */
function trimMessagesToBudget(
    systemPrompt: string,
    messages: AnthropicMessage[],
    maxTokens: number,
    contextLimit: number,
): { messages: AnthropicMessage[]; trimmed: number } {
    const maxInput = contextLimit - maxTokens - TOKEN_SAFETY_BUFFER;
    if (maxInput <= 0 || messages.length === 0) return { messages, trimmed: 0 };

    const systemTokens = estimateTokens(systemPrompt);
    const lastMsg = messages[messages.length - 1];
    let lastContent = lastMsg.content;

    // Hard-truncate last message if it alone exceeds the budget
    const lastTokens = estimateTokens(lastContent);
    const budgetForHistory = maxInput - systemTokens;
    if (lastTokens >= budgetForHistory) {
        const charLimit = Math.max(100, budgetForHistory * 4 - 200);
        lastContent = lastContent.substring(0, charLimit) + '\n...[prompt truncated to fit context window]';
        return { messages: [{ ...lastMsg, content: lastContent }], trimmed: messages.length - 1 };
    }

    // Walk history from newest to oldest (excluding last), add until budget depletes
    let budget = budgetForHistory - estimateTokens(lastContent);
    const kept: AnthropicMessage[] = [];
    for (let i = messages.length - 2; i >= 0; i--) {
        const t = estimateTokens(messages[i].content);
        if (budget - t < 0) break;
        budget -= t;
        kept.unshift(messages[i]);
    }

    const trimmed = messages.length - 1 - kept.length; // how many history msgs dropped
    return { messages: [...kept, { ...lastMsg, content: lastContent }], trimmed };
}

// ── Truncation detection ──────────────────────────────────────────────────────

/**
 * Detect if an LLM response was cut off at the token limit.
 * Heuristics: output tokens ≥ 95% of max_tokens, OR unbalanced braces/brackets.
 */
function isTruncated(response: LLMResponse, maxTokens: number): boolean {
    if (response.tokens_output >= maxTokens * 0.95) return true;

    const content = response.content;
    if (!content.trim()) return false;

    // Unbalanced JSON structures
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (const ch of content) {
        if (escaped) { escaped = false; continue; }
        if (ch === '\\' && inString) { escaped = true; continue; }
        if (ch === '"') { inString = !inString; continue; }
        if (!inString) {
            if (ch === '{' || ch === '[') depth++;
            if (ch === '}' || ch === ']') depth--;
        }
    }
    return depth > 0;
}

// ── Provider implementations ──────────────────────────────────────────────────

async function callAnthropic(
    model: string,
    systemPrompt: string,
    messages: AnthropicMessage[],
    maxTokens: number,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    const entry = anthropicPool.pick();
    // If rate-limited, wait for the cooldown
    const waitMs = entry.rateLimitedUntil - Date.now();
    if (waitMs > 0) {
        console.warn(`[KeyPool] All Anthropic keys rate-limited — waiting ${Math.ceil(waitMs / 1000)}s`);
        await sleep(waitMs);
    }

    const start = Date.now();
    let response: Response;
    try {
        response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': entry.key,
                'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({ model, max_tokens: maxTokens, system: systemPrompt, messages }),
            signal,
        });
    } catch (err) {
        anthropicPool.markError(entry.key);
        throw err;
    }

    if (!response.ok) {
        const error = await response.text();
        const errMsg = `Anthropic API error (${response.status}): ${error}`;
        if (response.status === 429) {
            const retryAfter = parseRetryAfter(new Error(errMsg)) ?? 60_000;
            anthropicPool.markRateLimited(entry.key, retryAfter);
        } else {
            anthropicPool.markError(entry.key);
        }
        throw new Error(errMsg);
    }

    const data = await response.json() as any;
    anthropicPool.markSuccess(entry.key);
    const tokensIn = data.usage?.input_tokens || 0;
    const tokensOut = data.usage?.output_tokens || 0;

    return {
        content: data.content?.[0]?.text || '',
        model,
        tokens_input: tokensIn,
        tokens_output: tokensOut,
        cost_usd: calculateCost(model, tokensIn, tokensOut),
        duration_ms: Date.now() - start,
        key_suffix: `...${entry.key.slice(-4)}`,
    };
}

async function callDeepSeek(
    model: string,
    systemPrompt: string,
    messages: AnthropicMessage[],
    maxTokens: number,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    const entry = deepseekPool.pick();
    // DeepSeek output hard-cap
    maxTokens = Math.min(maxTokens, 8192);

    // Trim conversation history to fit within DeepSeek's 131k context window
    const { messages: trimmedMessages, trimmed } = trimMessagesToBudget(
        systemPrompt, messages, maxTokens, CONTEXT_LIMITS.deepseek
    );
    if (trimmed > 0) {
        console.warn(`[DeepSeek] Trimmed ${trimmed} history message(s) to fit context window (${CONTEXT_LIMITS.deepseek} tokens)`);
    }

    const waitMs = entry.rateLimitedUntil - Date.now();
    if (waitMs > 0) await sleep(waitMs);

    const start = Date.now();
    let response: Response;
    try {
        response = await fetch('https://api.deepseek.com/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${entry.key}` },
            body: JSON.stringify({
                model,
                messages: [{ role: 'system', content: systemPrompt }, ...trimmedMessages],
                max_tokens: maxTokens,
            }),
            signal,
        });
    } catch (err) {
        deepseekPool.markError(entry.key);
        throw err;
    }

    if (!response.ok) {
        const error = await response.text();
        const errMsg = `DeepSeek API error (${response.status}): ${error}`;
        if (response.status === 429) {
            deepseekPool.markRateLimited(entry.key, parseRetryAfter(new Error(errMsg)) ?? 60_000);
        } else {
            deepseekPool.markError(entry.key);
        }
        throw new Error(errMsg);
    }

    const data = await response.json() as any;
    deepseekPool.markSuccess(entry.key);
    const tokensIn = data.usage?.prompt_tokens || 0;
    const tokensOut = data.usage?.completion_tokens || 0;

    return {
        content: data.choices?.[0]?.message?.content || '',
        model,
        tokens_input: tokensIn,
        tokens_output: tokensOut,
        cost_usd: calculateCost(model, tokensIn, tokensOut),
        duration_ms: Date.now() - start,
        key_suffix: `...${entry.key.slice(-4)}`,
    };
}

async function callOpenAI(
    model: string,
    systemPrompt: string,
    messages: AnthropicMessage[],
    maxTokens: number,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    const entry = openaiPool.pick();
    const waitMs = entry.rateLimitedUntil - Date.now();
    if (waitMs > 0) await sleep(waitMs);

    const start = Date.now();
    let response: Response;
    try {
        response = await fetch(
            process.env.OPENAI_API_URL || 'https://api.openai.com/v1/chat/completions',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${entry.key}` },
                body: JSON.stringify({
                    model,
                    messages: [{ role: 'system', content: systemPrompt }, ...messages],
                    max_tokens: maxTokens,
                }),
                signal,
            },
        );
    } catch (err) {
        openaiPool.markError(entry.key);
        throw err;
    }

    if (!response.ok) {
        const error = await response.text();
        const errMsg = `OpenAI API error (${response.status}): ${error}`;
        if (response.status === 429) {
            openaiPool.markRateLimited(entry.key, parseRetryAfter(new Error(errMsg)) ?? 60_000);
        } else {
            openaiPool.markError(entry.key);
        }
        throw new Error(errMsg);
    }

    const data = await response.json() as any;
    openaiPool.markSuccess(entry.key);
    const tokensIn = data.usage?.prompt_tokens || 0;
    const tokensOut = data.usage?.completion_tokens || 0;

    return {
        content: data.choices?.[0]?.message?.content || '',
        model,
        tokens_input: tokensIn,
        tokens_output: tokensOut,
        cost_usd: calculateCost(model, tokensIn, tokensOut),
        duration_ms: Date.now() - start,
        key_suffix: `...${entry.key.slice(-4)}`,
    };
}

// ── Router internals ──────────────────────────────────────────────────────────

function getProvider(model: string): 'anthropic' | 'deepseek' | 'openai' {
    if (model.startsWith('claude')) return 'anthropic';
    if (model.startsWith('deepseek')) return 'deepseek';
    return 'openai';
}

function hasKeyForModel(model: string): boolean {
    switch (getProvider(model)) {
        case 'anthropic': return anthropicPool.hasKeys;
        case 'deepseek':  return deepseekPool.hasKeys;
        case 'openai':    return openaiPool.hasKeys;
    }
}

async function callModel(
    model: string,
    systemPrompt: string,
    messages: AnthropicMessage[],
    maxTokens: number,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    switch (getProvider(model)) {
        case 'anthropic': return callAnthropic(model, systemPrompt, messages, maxTokens, signal);
        case 'deepseek':  return callDeepSeek(model, systemPrompt, messages, maxTokens, signal);
        case 'openai':    return callOpenAI(model, systemPrompt, messages, maxTokens, signal);
    }
}

// ── Continuation strategy ─────────────────────────────────────────────────────

const MAX_CONTINUATIONS = 3;

/**
 * Call the model and, if the response was truncated at the token limit,
 * automatically continue generating until the output is complete.
 * Uses multi-turn conversation: assistant partial → user "continue" → assistant rest.
 */
async function callWithContinuation(
    model: string,
    systemPrompt: string,
    initialMessages: AnthropicMessage[],
    maxTokens: number,
    label: string,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    let messages = [...initialMessages];
    let accumulated = '';
    let totalIn = 0;
    let totalOut = 0;
    let totalCost = 0;
    let totalMs = 0;
    let continuations = 0;

    for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
        const response = await withRetry(
            () => callModel(model, systemPrompt, messages, maxTokens, signal),
            3,
            `${label} turn ${turn + 1}`,
        );

        accumulated += response.content;
        totalIn += response.tokens_input;
        totalOut += response.tokens_output;
        totalCost += response.cost_usd;
        totalMs += response.duration_ms;

        if (!isTruncated(response, maxTokens) || turn === MAX_CONTINUATIONS) {
            if (turn > 0) {
                console.log(`[LLM Continuation] ${label}: completed in ${turn + 1} turns`);
            }
            break;
        }

        // Response was truncated — prepare continuation turn
        continuations++;
        console.warn(`[LLM Continuation] ${label}: truncated at ${response.tokens_output} tokens, continuing (turn ${turn + 2}/${MAX_CONTINUATIONS + 1})`);

        messages = [
            ...messages,
            { role: 'assistant', content: response.content },
            {
                role: 'user',
                content:
                    'Tu respuesta fue truncada por el límite de tokens. ' +
                    'Continúa EXACTAMENTE desde donde te quedaste — NO repitas nada de lo anterior. ' +
                    'Si estabas en medio de un JSON, continúa el JSON desde el punto exacto de corte.',
            },
        ];
    }

    return {
        content: accumulated,
        model,
        tokens_input: totalIn,
        tokens_output: totalOut,
        cost_usd: totalCost,
        duration_ms: totalMs,
        continuations,
    };
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function routeLLM(
    agentId: string,
    messages: { role: string; content: string }[],
    overrideModel?: string,
    extraSystemContext?: string,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    const config = getAgentConfig(agentId);
    const model = overrideModel || config.model;
    const maxTokens = config.max_tokens_per_task;
    const label = `[${agentId}/${model}]`;

    const systemPrompt = extraSystemContext
        ? `${config.system_prompt}\n\n---\n## DOCUMENTACIÓN TÉCNICA DE REFERENCIA\n${extraSystemContext}\n---`
        : config.system_prompt;

    try {
        return await callWithContinuation(model, systemPrompt, messages, maxTokens, label, signal);
    } catch (primaryErr) {
        // Don't fall back on AbortError — propagate immediately
        const primaryError = primaryErr as Error;
        if (primaryError.name === 'AbortError' || primaryError.message.includes('cancelled by user')) {
            throw primaryErr;
        }
        console.error(`[LLM Router] Primary model ${model} failed for ${agentId}:`, primaryError.message);

        if (
            config.fallback_model &&
            config.fallback_model !== model &&
            hasKeyForModel(config.fallback_model)
        ) {
            // If the signal was already aborted (e.g. user pressed Stop between primary failure
            // and fallback start), don't bother — the fallback fetch would also abort immediately.
            if (signal?.aborted) {
                console.log(`[LLM Router] Signal already aborted — skipping fallback for ${agentId}`);
                throw primaryErr;
            }
            console.log(`[LLM Router] Falling back to ${config.fallback_model} for ${agentId}`);
            try {
                return await callWithContinuation(
                    config.fallback_model, systemPrompt, messages, maxTokens,
                    `[${agentId}/${config.fallback_model}/fallback]`,
                    signal,
                );
            } catch (fallbackErr) {
                console.error(
                    `[LLM Router] Fallback ${config.fallback_model} also failed:`,
                    (fallbackErr as Error).message,
                );
                throw fallbackErr;
            }
        }
        throw primaryErr;
    }
}

/**
 * Lightweight single call — NO continuation, NO fallback.
 * Use for small, non-critical calls (e.g., reflection, classification).
 */
export async function routeLLMSimple(
    agentId: string,
    messages: { role: string; content: string }[],
    maxTokensOverride?: number,
    signal?: AbortSignal,
): Promise<LLMResponse> {
    const config = getAgentConfig(agentId);
    const model = config.model;
    const maxTokens = maxTokensOverride ?? Math.min(config.max_tokens_per_task, 2048);

    return withRetry(
        () => callModel(model, config.system_prompt, messages, maxTokens, signal),
        3,
        `[${agentId}/simple]`,
    );
}

/**
 * Direct LLM call with a fully custom system prompt.
 * Used for Q&A, summaries and other ad-hoc calls outside the agent pipeline.
 */
export async function routeLLMDirect(
    systemPrompt: string,
    messages: { role: string; content: string }[],
    model = 'claude-sonnet-4-6',
    maxTokens = 1024,
): Promise<LLMResponse> {
    return withRetry(
        () => callModel(model, systemPrompt, messages as AnthropicMessage[], maxTokens),
        2,
        '[direct]',
    );
}
