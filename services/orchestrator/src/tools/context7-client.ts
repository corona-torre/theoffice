/**
 * Context7 MCP HTTP client
 * Wraps the Context7 remote MCP server (https://mcp.context7.com/mcp)
 * using the Streamable HTTP transport (JSON-RPC 2.0).
 *
 * Two tools exposed by Context7:
 *   resolve-library-id  → canonical library slug from a human name
 *   get-library-docs    → markdown documentation for a library/topic
 */

const MCP_URL = 'https://mcp.context7.com/mcp';
const DEFAULT_DOC_TOKENS = 4000;

interface MCPResult {
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
}

interface MCPResponse {
    jsonrpc: '2.0';
    id: number | string;
    result?: MCPResult;
    error?: { code: number; message: string; data?: unknown };
}

// ─── Context7Client ───────────────────────────────────────────────────────────
export class Context7Client {
    private readonly apiKey: string;
    private sessionId: string | null = null;
    private initialized = false;
    private initPromise: Promise<void> | null = null;
    private reqId = 1;
    // Actual tool names + param names discovered at runtime via tools/list
    private resolveToolName = 'resolve-library-id';
    private docsToolName    = 'get-library-docs';
    private docsLibParam    = 'context7CompatibleLibraryID';
    private docsTopicParam  = 'topic';
    private docsTokenParam  = '';    // empty = no tokens param (omit from call)

    constructor(apiKey: string) {
        this.apiKey = apiKey;
    }

    // ── Session bootstrap (called once) ──────────────────────────────────────
    async ensureSession(): Promise<void> {
        if (this.initialized) return;
        if (this.initPromise) return this.initPromise;
        this.initPromise = this._initialize();
        return this.initPromise;
    }

    // ── Response parser (handles both JSON and SSE) ───────────────────────────
    private async parseResponse(res: Response): Promise<MCPResponse> {
        const ct = res.headers.get('content-type') ?? '';
        const body = await res.text();

        if (ct.includes('text/event-stream')) {
            // Parse SSE: extract the last `data:` line that is valid JSON-RPC
            const lines = body.split('\n');
            for (let i = lines.length - 1; i >= 0; i--) {
                const line = lines[i].trim();
                if (line.startsWith('data:')) {
                    try {
                        return JSON.parse(line.slice(5).trim()) as MCPResponse;
                    } catch { continue; }
                }
            }
            throw new Error(`No JSON-RPC data found in SSE response`);
        }

        // Assume JSON
        return JSON.parse(body) as MCPResponse;
    }

    // ── Session init ──────────────────────────────────────────────────────────
    private async _initialize(): Promise<void> {
        const res = await fetch(MCP_URL, {
            method: 'POST',
            headers: this._headers(),
            body: JSON.stringify({
                jsonrpc: '2.0',
                method: 'initialize',
                params: {
                    protocolVersion: '2024-11-05',
                    capabilities: {},
                    clientInfo: { name: 'theoffice-orchestrator', version: '2.0.0' },
                },
                id: this.reqId++,
            }),
        });

        if (!res.ok) {
            const body = await res.text();
            throw new Error(`Context7 init HTTP ${res.status}: ${body}`);
        }

        const sid = res.headers.get('Mcp-Session-Id');
        if (sid) this.sessionId = sid;

        const data = await this.parseResponse(res);
        if (data.error) throw new Error(`Context7 init error: ${data.error.message}`);

        // Send initialized notification (required by MCP spec)
        await fetch(MCP_URL, {
            method: 'POST',
            headers: this._headers(),
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
        }).catch(() => { });

        // Discover available tools + their schemas
        const toolsRes = await fetch(MCP_URL, {
            method: 'POST',
            headers: this._headers(),
            body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: this.reqId++ }),
        });
        if (toolsRes.ok) {
            const toolsData = await this.parseResponse(toolsRes) as any;
            const tools: any[] = toolsData?.result?.tools ?? [];
            const names = tools.map((t: any) => t.name);
            console.log(`[Context7] Available tools: ${names.join(', ') || '(none)'}`);

            // Map discovered tool names to our internal names
            const resolveT = tools.find((t: any) => t.name.includes('resolve'));
            const docsT    = tools.find((t: any) => t.name.includes('doc') || t.name.includes('query'));
            if (resolveT) this.resolveToolName = resolveT.name;
            if (docsT) {
                this.docsToolName = docsT.name;
                // Discover argument names from schema
                const props = docsT.inputSchema?.properties ?? {};
                const paramNames = Object.keys(props);
                console.log(`[Context7] ${docsT.name} params: ${paramNames.join(', ')}`);
                // Map the known Context7 param names
                this.docsLibParam   = paramNames.find(p => p.toLowerCase().includes('library') || p === 'libraryId' || p.toLowerCase().includes('id')) ?? 'context7CompatibleLibraryID';
                this.docsTopicParam = paramNames.find(p => p.toLowerCase().includes('topic') || p.toLowerCase().includes('query')) ?? 'topic';
                // Only set token param if the schema actually has it
                this.docsTokenParam = paramNames.find(p => p.toLowerCase().includes('token') || p.toLowerCase().includes('limit') || p.toLowerCase().includes('max')) ?? '';
                console.log(`[Context7] Mapped: lib="${this.docsLibParam}" topic="${this.docsTopicParam}" tokens="${this.docsTokenParam}"`);
            }
        }

        this.initialized = true;
        console.log(`[Context7] Session ready — resolve="${this.resolveToolName}" docs="${this.docsToolName}"`);
    }

    // ── Tool call helper ──────────────────────────────────────────────────────
    private async callTool(name: string, args: Record<string, unknown>): Promise<string> {
        await this.ensureSession();

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);

        const res = await fetch(MCP_URL, {
            method: 'POST',
            headers: this._headers(),
            signal: controller.signal,
            body: JSON.stringify({
                jsonrpc: '2.0',
                method: 'tools/call',
                params: { name, arguments: args },
                id: this.reqId++,
            }),
        }).finally(() => clearTimeout(timeout));

        if (!res.ok) {
            const body = await res.text();
            throw new Error(`Context7 tool HTTP ${res.status}: ${body}`);
        }

        const data = await this.parseResponse(res);
        if (data.error) throw new Error(`Context7 tool error: ${data.error.message}`);
        if (data.result?.isError) {
            const errText = data.result?.content?.[0]?.text ?? 'unknown error';
            throw new Error(`Context7 error result: ${errText}`);
        }

        return data.result?.content?.[0]?.text ?? '';
    }

    private _headers(): Record<string, string> {
        const h: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json, text/event-stream',
            'Authorization': `Bearer ${this.apiKey}`,
        };
        if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
        return h;
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * Resolve a human library name to its Context7 canonical ID.
     * e.g. "nextjs" → "/vercel/next.js"
     */
    async resolveLibrary(libraryName: string): Promise<string> {
        await this.ensureSession();
        const text = await this.callTool(this.resolveToolName, { libraryName });
        // Context7 returns text like: "The Context7-compatible library ID is: /vercel/next.js"
        // Extract the ID (starts with /)
        const match = text.match(/\/[\w\-./]+/);
        if (!match) throw new Error(`Could not extract library ID from: ${text.substring(0, 100)}`);
        return match[0];
    }

    /**
     * Fetch documentation for a library + topic.
     * Returns markdown text, capped at maxTokens (approx, based on Context7's own limit).
     */
    async fetchDocs(
        libraryId: string,
        topic = 'general',
        maxTokens = DEFAULT_DOC_TOKENS,
    ): Promise<string> {
        await this.ensureSession();  // ensure tool names + params discovered before using them
        const args: Record<string, unknown> = {
            [this.docsLibParam]:   libraryId,
            [this.docsTopicParam]: topic,
        };
        if (this.docsTokenParam) args[this.docsTokenParam] = maxTokens;
        return this.callTool(this.docsToolName, args);
    }
}

// ── Singleton ─────────────────────────────────────────────────────────────────
let _client: Context7Client | null = null;

export function getContext7Client(): Context7Client {
    if (!_client) {
        const key = process.env.CONTEXT7_API_KEY;
        if (!key) throw new Error('CONTEXT7_API_KEY not set');
        _client = new Context7Client(key);
    }
    return _client;
}
