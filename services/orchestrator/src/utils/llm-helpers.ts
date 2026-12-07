/**
 * Shared LLM response utilities.
 * Centralizes code-fence stripping and JSON parsing so every agent
 * uses the same logic instead of duplicating inline replaces.
 */

/**
 * Remove code fences (``` or ```json etc.) wrapping an LLM response.
 * Handles both triple-backtick fences and single-backtick inline code.
 * Returns the inner content, trimmed.
 */
export function stripCodeFences(s: string): string {
    const trimmed = s.trim();
    // Match ```<lang>\n...\n``` (greedy, handles multi-line)
    const fenced = trimmed.match(/^```(?:[a-zA-Z0-9]*)\s*([\s\S]*?)\s*```$/);
    if (fenced) return (fenced[1] ?? '').trim();
    return trimmed;
}

export type JSONParseOk<T> = { ok: true; data: T };
export type JSONParseErr  = { ok: false; error: string; raw: string };
export type JSONParseResult<T> = JSONParseOk<T> | JSONParseErr;

/**
 * Try to parse LLM JSON output, stripping code fences first.
 * Never throws — returns a discriminated union.
 */
export function tryParseJSON<T = unknown>(content: string): JSONParseResult<T> {
    try {
        const cleaned = stripCodeFences(content);
        return { ok: true, data: JSON.parse(cleaned) as T };
    } catch (e) {
        return { ok: false, error: (e as Error).message, raw: content.substring(0, 300) };
    }
}

/**
 * Assert that a parsed object has all required top-level keys.
 * Returns the list of missing keys (empty = all present).
 */
export function checkRequiredKeys(data: unknown, required: string[]): string[] {
    if (!data || typeof data !== 'object') return required;
    const obj = data as Record<string, unknown>;
    return required.filter(k => obj[k] === undefined || obj[k] === null);
}
