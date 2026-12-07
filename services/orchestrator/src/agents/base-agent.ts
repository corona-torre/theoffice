import { routeLLM, LLMResponse } from './llm-router';
import { getAgentConfig } from '../config/loader';
import { stripCodeFences, tryParseJSON, checkRequiredKeys } from '../utils/llm-helpers';
import { getAuditLogger } from '../audit/audit-logger';
import { getBus } from '../bus/redis-bus';
import { AgentStateRepo, TasksRepo, AgentMessagesRepo, ContextRepo, RequestsRepo, DocsCacheRepo } from '../db/repositories';
import { getContext7Client } from '../tools/context7-client';
import { getWorkspace } from '../tools/workspace';

// ── Per-agent library registry ────────────────────────────────────────────────
// Each agent specialises in a set of libraries. These IDs are Context7-compatible.
// Pre-warmed at startup; served from cache on every think() call.
const AGENT_LIBRARIES: Record<string, string[]> = {
    lead:      [],
    backend:   [
        '/nodejs/node', '/expressjs/express', '/brianc/node-postgres', '/redis/node-redis',
        '/microsoft/typescript', '/golang/go', '/python/cpython',
        '/elixir-lang/elixir', '/phoenixframework/phoenix',
    ],
    frontend:  ['/vercel/next.js', '/facebook/react', '/tailwindlabs/tailwindcss', '/microsoft/typescript'],
    qa:        ['/jestjs/jest', '/microsoft/playwright', '/microsoft/typescript'],
    content:   [],
    scheduler: [],
    architect: ['/donnemartin/system-design-primer', '/microsoft/typescript'],
    dba:       ['/prisma/prisma', '/typeorm/typeorm', '/brianc/node-postgres'],
    auditor:   ['/microsoft/typescript', '/donnemartin/system-design-primer'],
    security:  ['/microsoft/typescript'],
    devops:    ['/microsoft/typescript'],
};

// Token budget for injected docs per think() call (~1500 tokens ≈ 6000 chars)
const DOCS_INJECT_CHAR_LIMIT = 6000;

// Simple keyword → libraryId map for relevance detection
const KEYWORD_MAP: Record<string, string> = {
    // Node.js
    'node':        '/nodejs/node',
    'express':     '/expressjs/express',
    'postgres':    '/brianc/node-postgres',
    'postgresql':  '/brianc/node-postgres',
    'pg ':         '/brianc/node-postgres',
    'redis':       '/redis/node-redis',
    // Frontend
    'react':       '/facebook/react',
    'next':        '/vercel/next.js',
    'nextjs':      '/vercel/next.js',
    'next.js':     '/vercel/next.js',
    'tailwind':    '/tailwindlabs/tailwindcss',
    // TypeScript
    'typescript':  '/microsoft/typescript',
    ' ts ':        '/microsoft/typescript',
    // Testing
    'jest':        '/jestjs/jest',
    'playwright':  '/microsoft/playwright',
    'test':        '/jestjs/jest',
    // Go
    'golang':      '/golang/go',
    ' go ':        '/golang/go',
    'goroutine':   '/golang/go',
    'gofunc':      '/golang/go',
    // Python
    'python':      '/python/cpython',
    'django':      '/python/cpython',
    'fastapi':     '/python/cpython',
    'flask':       '/python/cpython',
    ' py ':        '/python/cpython',
    // Elixir / Phoenix
    'elixir':      '/elixir-lang/elixir',
    'phoenix':     '/phoenixframework/phoenix',
    'liveview':    '/phoenixframework/phoenix',
    'genserver':   '/elixir-lang/elixir',
    'otp':         '/elixir-lang/elixir',
    'ecto':        '/elixir-lang/elixir',
    // Architect / System Design
    'architecture': '/donnemartin/system-design-primer',
    'microservice': '/donnemartin/system-design-primer',
    'distributed':  '/donnemartin/system-design-primer',
    'scalab':       '/donnemartin/system-design-primer',
    // DBA / ORM
    'prisma':       '/prisma/prisma',
    'typeorm':      '/typeorm/typeorm',
    'migration':    '/prisma/prisma',
    'schema':       '/prisma/prisma',
};

export abstract class BaseAgent {
    readonly id: string;
    readonly config: ReturnType<typeof getAgentConfig>;
    private audit = getAuditLogger();
    private bus = getBus();
    // Tarea activa: se setea en run() para que think() y delegate() la usen automáticamente
    private currentTask: Record<string, unknown> | null = null;
    private abortController: AbortController | null = null;

    constructor(id: string) {
        this.id = id;
        this.config = getAgentConfig(id);
    }

    /** Abort the currently running LLM call (used by AgentRegistry on cancel). */
    abort(requestId?: string): void {
        if (!requestId || this.currentTask?.request_id === requestId) {
            this.abortController?.abort(new Error('Task cancelled by user'));
        }
    }

    abstract processTask(task: Record<string, unknown>): Promise<string>;

    // ── Context7 docs helpers ─────────────────────────────────────────────

    /**
     * Explicitly fetch docs for a library + topic.
     * Checks cache first (TTL 48h), falls back to Context7 API.
     * Returns empty string on error (never throws — agents must not crash on docs failure).
     */
    async getDocs(libraryName: string, topic = 'general'): Promise<string> {
        try {
            const c7 = getContext7Client();
            // Resolve name → canonical ID
            let libId = Object.entries(KEYWORD_MAP).find(
                ([k]) => k.trim() === libraryName.toLowerCase().trim()
            )?.[1];
            if (!libId) {
                libId = await c7.resolveLibrary(libraryName);
            }
            // Cache check
            const cached = await DocsCacheRepo.get(libId, topic);
            if (cached) return cached;
            // Fetch from Context7
            const docs = await c7.fetchDocs(libId, topic, 3000);
            if (docs) await DocsCacheRepo.upsert(libId, topic, docs);
            return docs;
        } catch (err) {
            console.warn(`[${this.id}] getDocs(${libraryName}/${topic}) failed:`, (err as Error).message);
            return '';
        }
    }

    /**
     * Build injected docs context for a prompt.
     * Detects tech keywords → looks up cached docs → trims to budget.
     */
    private async buildDocsContext(prompt: string): Promise<string | undefined> {
        const agentLibs = AGENT_LIBRARIES[this.id];
        if (!agentLibs?.length) return undefined;

        const lower = prompt.toLowerCase();
        // Find which of this agent's libraries are relevant to the prompt
        const relevant: string[] = [];
        for (const [keyword, libId] of Object.entries(KEYWORD_MAP)) {
            if (lower.includes(keyword) && agentLibs.includes(libId) && !relevant.includes(libId)) {
                relevant.push(libId);
            }
        }
        // If no keyword match, use all agent libs (always have context available)
        const libIds = relevant.length ? relevant : agentLibs.slice(0, 2);

        // Bulk cache lookup
        const cached = await DocsCacheRepo.batchGet(libIds);
        if (!Object.keys(cached).length) return undefined;

        // Concatenate up to char budget, most relevant first
        const parts: string[] = [];
        let totalChars = 0;
        for (const libId of libIds) {
            const doc = cached[libId];
            if (!doc) continue;
            const remaining = DOCS_INJECT_CHAR_LIMIT - totalChars;
            if (remaining <= 0) break;
            const snippet = doc.length > remaining ? doc.substring(0, remaining) + '\n...' : doc;
            parts.push(`### ${libId}\n${snippet}`);
            totalChars += snippet.length;
        }

        return parts.length ? parts.join('\n\n') : undefined;
    }

    // ── Pensamiento con memoria de contexto ──────────────────────────────
    async think(prompt: string): Promise<LLMResponse> {
        const requestId = this.currentTask?.request_id as string | undefined;

        await this.updateState('thinking');
        await this.audit.log({
            agent_id: this.id,
            event_type: 'thinking',
            request_id: requestId,
            task_id: this.currentTask?.id as string | undefined,
            message: `${prompt.substring(0, 100)}...`,
        });

        // Cargar historial de conversación para este request
        const history = requestId
            ? await ContextRepo.getHistory(this.id, requestId)
            : [];

        const messages = [
            ...history,
            { role: 'user', content: prompt },
        ];

        // Build docs context (cache-only, no blocking API call here)
        const docsContext = await this.buildDocsContext(prompt);

        const response = await routeLLM(this.id, messages, undefined, docsContext, this.abortController?.signal ?? undefined);

        // Persistir el nuevo intercambio en el contexto
        if (requestId) {
            await ContextRepo.appendMessages(this.id, requestId, [
                { role: 'user', content: prompt },
                { role: 'assistant', content: response.content },
            ]);
        }

        await this.audit.log({
            agent_id: this.id,
            event_type: 'responding',
            request_id: requestId,
            task_id: this.currentTask?.id as string | undefined,
            message: response.content.substring(0, 200),
            metadata: {
                model: response.model,
                duration_ms: response.duration_ms,
                history_messages: history.length,
            },
            tokens_input: response.tokens_input,
            tokens_output: response.tokens_output,
            cost_usd: response.cost_usd,
        });

        return response;
    }

    /**
     * Think WITHOUT loading or saving conversation history.
     * Use for independent, self-contained calls (e.g., batch file generation)
     * where accumulating prior turns would bloat context and waste tokens.
     */
    protected async thinkStateless(prompt: string): Promise<LLMResponse> {
        const requestId = this.currentTask?.request_id as string | undefined;
        await this.updateState('thinking');
        await this.audit.log({
            agent_id: this.id,
            event_type: 'thinking',
            request_id: requestId,
            task_id: this.currentTask?.id as string | undefined,
            message: `[stateless] ${prompt.substring(0, 100)}...`,
        });

        const docsContext = await this.buildDocsContext(prompt);
        const response = await routeLLM(this.id, [{ role: 'user', content: prompt }], undefined, docsContext, this.abortController?.signal ?? undefined);

        await this.audit.log({
            agent_id: this.id,
            event_type: 'responding',
            request_id: requestId,
            task_id: this.currentTask?.id as string | undefined,
            message: response.content.substring(0, 200),
            metadata: { model: response.model, duration_ms: response.duration_ms, stateless: true },
            tokens_input: response.tokens_input,
            tokens_output: response.tokens_output,
            cost_usd: response.cost_usd,
        });
        return response;
    }

    /**
     * Stateless version of thinkJSON — no conversation history.
     * Use for batch file generation prompts.
     */
    protected async thinkJSONStateless<T = Record<string, unknown>>(
        prompt: string,
        requiredKeys?: string[],
    ): Promise<T> {
        const response = await this.thinkStateless(prompt);
        const result = tryParseJSON<T>(response.content);

        if (result.ok) {
            if (requiredKeys?.length) {
                const missing = checkRequiredKeys(result.data, requiredKeys);
                if (missing.length) {
                    console.warn(`[${this.id}] thinkJSONStateless: missing keys [${missing.join(', ')}]`);
                }
            }
            return result.data;
        }

        // Retry with correction — still stateless (no history)
        console.warn(`[${this.id}] thinkJSONStateless parse failed: ${result.error}. Retrying.`);
        const correction = await this.thinkStateless(
            `Tu respuesta anterior no es JSON válido. Error: ${result.error}\n\n` +
            `Responde ÚNICAMENTE con JSON válido, sin markdown, sin texto adicional:\n\n` +
            `Contexto original resumido: ${prompt.substring(0, 300)}...`,
        );
        const retryResult = tryParseJSON<T>(correction.content);
        if (retryResult.ok) return retryResult.data;

        throw new Error(`[${this.id}] thinkJSONStateless failed after retry: ${retryResult.error}`);
    }

    /**
     * Think and parse the response as JSON.
     * On parse failure, sends a correction follow-up and retries once.
     * On second failure, throws so the agent can fall back or fail gracefully.
     *
     * @param prompt       The prompt to send.
     * @param requiredKeys Optional list of top-level keys that must be present.
     */
    protected async thinkJSON<T = Record<string, unknown>>(
        prompt: string,
        requiredKeys?: string[],
    ): Promise<T> {
        const response = await this.think(prompt);
        const result = tryParseJSON<T>(response.content);

        if (result.ok) {
            if (requiredKeys?.length) {
                const missing = checkRequiredKeys(result.data, requiredKeys);
                if (missing.length) {
                    console.warn(`[${this.id}] thinkJSON: missing required keys [${missing.join(', ')}]`);
                }
            }
            return result.data;
        }

        // JSON parse failed — send a correction turn
        console.warn(`[${this.id}] thinkJSON parse failed: ${result.error}. Sending correction.`);
        const correction = await this.think(
            `Tu respuesta anterior no es JSON válido. Error: ${result.error}\n\n` +
            `Responde ÚNICAMENTE con JSON válido, sin markdown, sin texto adicional, sin explicaciones. ` +
            `Solo el objeto JSON requerido.`,
        );
        const retryResult = tryParseJSON<T>(correction.content);
        if (retryResult.ok) return retryResult.data;

        throw new Error(`[${this.id}] JSON parse failed after correction retry: ${retryResult.error}`);
    }

    // ── Task creation & dispatch helpers ─────────────────────────────────

    /**
     * Create a task in 'pending' state without dispatching.
     * For building dependency DAGs (used by Lead and QA iteration loop).
     */
    protected async createPendingTask(
        agentId: string,
        description: string,
        requestId: string,
        inputData?: Record<string, unknown>,
        taskType?: string,
        options: {
            depends_on?: string[];
            iteration?: number;
            max_iterations?: number;
            original_agent_id?: string;
        } = {}
    ): Promise<Record<string, unknown>> {
        const task = await TasksRepo.createWithDeps({
            request_id: requestId,
            agent_id: agentId,
            type: taskType || 'analyze',
            description,
            input_data: inputData,
            parent_task_id: this.currentTask?.id as string | undefined,
            depends_on: options.depends_on || [],
            iteration: options.iteration ?? 0,
            max_iterations: options.max_iterations ?? 3,
            original_agent_id: options.original_agent_id,
        });

        await AgentMessagesRepo.insert({
            from_agent: this.id,
            to_agent: agentId,
            message_type: 'scheduled',
            content: description.substring(0, 500),
            task_id: task.id,
            request_id: requestId,
        });

        return task;
    }

    /**
     * Dispatch an already-created task (publishes task:assigned to the bus).
     * Used by Lead to kick off root tasks and by QA to start revision tasks.
     */
    protected async dispatchTask(task: Record<string, unknown>, agentId: string): Promise<void> {
        await this.bus.publish('tasks', {
            id: task.id as string,
            type: 'task:assigned',
            payload: { task, target: agentId },
            source: this.id as any,
        });
    }

    // ── Delegación con parent_task_id automático ──────────────────────────
    async delegate(
        targetAgentId: string,
        taskDescription: string,
        requestId: string,
        inputData?: Record<string, unknown>,
        taskType?: string,
        depends_on: string[] = [],
    ): Promise<Record<string, unknown>> {
        if (!this.config.can_delegate_to.includes(targetAgentId)) {
            throw new Error(`${this.id} cannot delegate to ${targetAgentId}`);
        }

        const task = await TasksRepo.createWithDeps({
            request_id: requestId,
            agent_id: targetAgentId,
            type: taskType || 'analyze',
            description: taskDescription,
            input_data: inputData,
            parent_task_id: this.currentTask?.id as string | undefined,
            depends_on,
        });

        await AgentMessagesRepo.insert({
            from_agent: this.id,
            to_agent: targetAgentId,
            message_type: 'delegate',
            content: taskDescription.substring(0, 500),
            task_id: task.id,
            request_id: requestId,
        });

        await this.audit.log({
            agent_id: this.id,
            event_type: 'delegating',
            request_id: requestId,
            task_id: this.currentTask?.id as string | undefined,
            message: `→ ${targetAgentId}: ${taskDescription.substring(0, 100)}`,
        });

        // Only dispatch immediately if no dependencies
        if (depends_on.length === 0) {
            await this.bus.publish('tasks', {
                id: task.id,
                type: 'task:assigned',
                payload: { task, target: targetAgentId },
                source: this.id as 'lead' | 'backend' | 'frontend' | 'qa' | 'content' | 'scheduler',
            });
        }

        return task;
    }

    async respond(message: string, requestId?: string, taskId?: string): Promise<void> {
        await this.audit.log({
            agent_id: this.id,
            event_type: 'done',
            request_id: requestId,
            task_id: taskId,
            message: message.substring(0, 500),
        });

        await this.bus.publish('responses', {
            id: taskId || requestId || '',
            type: 'agent:response',
            payload: { agent_id: this.id, message, request_id: requestId, task_id: taskId },
            source: this.id as 'lead' | 'backend' | 'frontend' | 'qa' | 'content' | 'scheduler',
        });
    }

    async updateState(status: string, taskId?: string): Promise<void> {
        await AgentStateRepo.update(this.id, {
            status,
            current_task_id: taskId || null,
        });

        await this.bus.publish('agent_state', {
            id: this.id,
            type: 'state:update',
            payload: { agent_id: this.id, status, task_id: taskId },
            source: this.id as 'lead' | 'backend' | 'frontend' | 'qa' | 'content' | 'scheduler',
        });
    }

    async heartbeat(): Promise<void> {
        await AgentStateRepo.update(this.id, {});
    }

    /**
     * Attempt to extract complete file objects from a possibly-truncated LLM response.
     * Falls back gracefully — returns whatever complete files could be parsed.
     */
    protected extractFilesFromResponse(rawContent: string): Array<{ path: string; content: string }> {
        // Try normal parse first
        try {
            const parsed = JSON.parse(stripCodeFences(rawContent));
            if (Array.isArray(parsed.files)) return parsed.files;
        } catch { /* fall through to partial extraction */ }

        // Partial extraction: find complete {"path": "...", "content": "..."} objects
        const files: Array<{ path: string; content: string }> = [];
        // Match each file object greedily — look for "path": "..." followed by "content": "..."
        const pathPattern = /"path"\s*:\s*"([^"]+)"/g;
        let match: RegExpExecArray | null;
        const positions: Array<{ path: string; start: number }> = [];

        while ((match = pathPattern.exec(rawContent)) !== null) {
            positions.push({ path: match[1], start: match.index });
        }

        for (let i = 0; i < positions.length; i++) {
            const { path: filePath, start } = positions[i];
            const end = i + 1 < positions.length ? positions[i + 1].start : rawContent.length;
            const segment = rawContent.substring(start, end);

            // Extract content value — find "content": "..." (handling escaped quotes)
            const contentMatch = /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/s.exec(segment);
            if (contentMatch) {
                try {
                    // Unescape the JSON string content
                    const unescaped = JSON.parse(`"${contentMatch[1]}"`);
                    files.push({ path: filePath, content: unescaped });
                } catch { /* skip this file */ }
            }
        }

        if (files.length > 0) {
            console.warn(`[${this.id}] Partial JSON recovery: extracted ${files.length} files from truncated response`);
        }
        return files;
    }

    /**
     * Write files produced by an agent to the project workspace.
     * Expects parsed JSON with a `files` array: [{ path: string, content: string }]
     * Silently skips if no workspace_slug in input_data or no files in response.
     */
    protected async writeWorkspaceFiles(
        task: Record<string, unknown>,
        parsed: Record<string, unknown>
    ): Promise<string[]> {
        const inputData = task.input_data as Record<string, unknown> | undefined;
        const slug = inputData?.workspace_slug as string | undefined;
        if (!slug) return [];

        const files = parsed.files as Array<{ path: string; content: string }> | undefined;
        if (!Array.isArray(files) || files.length === 0) return [];

        const ws = getWorkspace(slug);
        await ws.init();

        const written: string[] = [];
        for (const file of files) {
            if (!file.path || typeof file.content !== 'string') continue;
            try {
                await ws.writeFile(file.path, file.content);
                written.push(file.path);
                console.log(`[${this.id}] Wrote: ${slug}/${file.path}`);
            } catch (err) {
                console.warn(`[${this.id}] Failed to write ${file.path}:`, (err as Error).message);
            }
        }

        if (written.length > 0) {
            const commitMsg = `feat(${this.id}): add ${written.length} file(s) — ${written.slice(0, 3).join(', ')}${written.length > 3 ? '...' : ''}`;
            await ws.gitCommit(this.id, commitMsg);
        }

        return written;
    }

    /** Read the shared blackboard state for this project workspace. */
    protected async readGlobalState(wsSlug: string): Promise<Record<string, any> | null> {
        if (!wsSlug) return null;
        try {
            const ws = getWorkspace(wsSlug);
            const raw = await ws.readFile('global_state.json');
            return JSON.parse(raw);
        } catch {
            return null;
        }
    }

    /**
     * Update this agent's section in the shared blackboard.
     * Called at the END of processTask() to record what was delivered.
     */
    protected async updateGlobalState(
        wsSlug: string,
        update: {
            artifacts_delivered?: string[];
            summary?: string;
            open_issues?: string[];
            dod_updates?: Array<{ id: string; status: 'pass' | 'fail' | 'pending'; evidence: string }>;
        }
    ): Promise<void> {
        if (!wsSlug) return;
        try {
            const ws = getWorkspace(wsSlug);
            let state: any = {};
            try {
                const raw = await ws.readFile('global_state.json');
                state = JSON.parse(raw);
            } catch { return; /* no global state yet */ }

            // Update this agent's handshake
            if (!state.handshakes) state.handshakes = {};
            const hs = state.handshakes[this.id] || {};
            state.handshakes[this.id] = {
                ...hs,
                done: true,
                completed_at: new Date().toISOString(),
                artifacts_delivered: update.artifacts_delivered ?? hs.artifacts_delivered ?? [],
                summary: update.summary ?? hs.summary ?? '',
                open_issues: update.open_issues ?? hs.open_issues ?? [],
            };

            // Update individual DoD items
            if (update.dod_updates?.length) {
                if (!state.dod) state.dod = [];
                for (const upd of update.dod_updates) {
                    const item = (state.dod as any[]).find(d => d.id === upd.id);
                    if (item) {
                        item.status = upd.status;
                        item.evidence = upd.evidence;
                        item.verified_by = this.id;
                        item.verified_at = new Date().toISOString();
                    }
                }
            }

            // Append open issues to global list
            if (update.open_issues?.length) {
                if (!state.open_issues) state.open_issues = [];
                for (const issue of update.open_issues) {
                    (state.open_issues as any[]).push({
                        issue,
                        reported_by: this.id,
                        reported_at: new Date().toISOString(),
                        status: 'open',
                    });
                }
            }

            state.last_updated_by = this.id;
            state.last_updated_at = new Date().toISOString();

            await ws.writeFile('global_state.json', JSON.stringify(state, null, 2));
            console.log(`[${this.id}] Updated global_state.json (handshake done, ${update.artifacts_delivered?.length ?? 0} artifacts)`);
        } catch (err) {
            console.warn(`[${this.id}] Could not update global_state.json: ${(err as Error).message}`);
        }
    }

    async run(task: Record<string, unknown>): Promise<void> {
        this.currentTask = task;
        this.abortController = new AbortController();
        try {
            await this.updateState('working', task.id as string);
            await TasksRepo.updateStatus(task.id as string, 'working');

            const result = await this.processTask(task);

            await TasksRepo.updateStatus(task.id as string, 'done', { result });
            await this.respond(result, task.request_id as string, task.id as string);
            await this.updateState('idle');

            // Notify the registry to dispatch any tasks that are now unblocked
            await this.bus.publish('tasks', {
                id: task.id as string,
                type: 'task:completed',
                payload: {
                    request_id: task.request_id,
                    task_id: task.id,
                    agent_id: this.id,
                    status: 'done',
                },
                source: this.id as any,
            });
        } catch (err) {
            const errorMsg = (err as Error).message;
            const isCancelled = (err as Error).name === 'AbortError' || errorMsg.includes('cancelled by user');
            const finalStatus = isCancelled ? 'cancelled' : 'failed';

            if (!isCancelled) {
                console.error(`[${this.id}] Task ${task.id} failed:`, errorMsg);
            } else {
                console.log(`[${this.id}] Task ${task.id} cancelled`);
            }

            await TasksRepo.updateStatus(task.id as string, finalStatus, { error: errorMsg });
            await this.audit.log({
                agent_id: this.id,
                event_type: 'error',
                task_id: task.id as string,
                request_id: task.request_id as string,
                message: isCancelled ? 'Task cancelled by user' : `Error: ${errorMsg}`,
            });
            await this.updateState('idle');

            // Notify registry of completion so it can cascade-cancel/fail dependents
            await this.bus.publish('tasks', {
                id: task.id as string,
                type: 'task:completed',
                payload: {
                    request_id: task.request_id,
                    task_id: task.id,
                    agent_id: this.id,
                    status: finalStatus,
                },
                source: this.id as any,
            });
        } finally {
            this.abortController = null;
            this.currentTask = null;
        }
    }
}
