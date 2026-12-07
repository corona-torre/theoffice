import { BaseAgent } from './base-agent';
import { LeadAgent } from './lead';
import { BackendAgent } from './backend';
import { FrontendAgent } from './frontend';
import { QAAgent } from './qa';
// import { ContentAgent } from './content'; // disabled
import { SchedulerAgent } from './scheduler';
import { ArchitectAgent } from './architect';
import { DBAAgent } from './dba';
import { SecurityAgent } from './security';
import { AuditorAgent } from './auditor';
import { DevOpsAgent } from './devops';
import { getBus } from '../bus/redis-bus';
import { RequestsRepo, TasksRepo, DocsCacheRepo } from '../db/repositories';
import { getAuditLogger } from '../audit/audit-logger';
import { loadConfig } from '../config/loader';
import { getContext7Client } from '../tools/context7-client';
import { slugify, Workspace } from '../tools/workspace';
import { query } from '../db/client';
import { KeyedAsyncQueue } from '../utils/keyed-async-queue';

// Libraries to pre-warm per agent: [libraryName, context7Id, topic]
const PREWARM_LIBS: Array<[string, string, string]> = [
    // Backend — Node.js stack
    ['Node.js',      '/nodejs/node',            'http servers and modules'],
    ['Express',      '/expressjs/express',       'routing and middleware'],
    ['node-postgres','/brianc/node-postgres',    'queries and connection pool'],
    ['node-redis',   '/redis/node-redis',        'commands and client setup'],
    ['TypeScript',   '/microsoft/typescript',    'types interfaces generics'],
    // Frontend
    ['Next.js',      '/vercel/next.js',          'app router and server components'],
    ['React',        '/facebook/react',          'hooks and component patterns'],
    ['Tailwind CSS', '/tailwindlabs/tailwindcss','responsive design flexbox grid colors'],
    // QA
    ['Jest',         '/jestjs/jest',             'matchers mocking and setup'],
    ['Playwright',   '/microsoft/playwright',    'browser automation and assertions'],
    // Polyglot — Go, Python, Elixir/Phoenix
    ['Go',           '/golang/go',               'http concurrency goroutines'],
    ['Python',       '/python/cpython',          'standard library and built-ins'],
    ['Elixir',       '/elixir-lang/elixir',      'processes pattern matching OTP'],
    ['Phoenix',      '/phoenixframework/phoenix', 'router controllers liveview'],
    // Architect
    ['System Design Primer', '/donnemartin/system-design-primer', 'distributed systems scalability'],
    // DBA
    ['Prisma',       '/prisma/prisma',            'schema migrations queries'],
    ['TypeORM',      '/typeorm/typeorm',           'entities relations migrations'],
];

export class AgentRegistry {
    private agents: Map<string, BaseAgent> = new Map();
    private scheduler: SchedulerAgent;
    private bus = getBus();
    private audit = getAuditLogger();
    /** Serializes task execution per agent — prevents concurrent tasks for the same agent */
    private taskQueue = new KeyedAsyncQueue();
    /** Set of request IDs that are currently paused */
    private pausedRequests = new Set<string>();

    constructor() {
        const config = loadConfig();

        this.agents.set('lead', new LeadAgent());
        this.agents.set('backend', new BackendAgent());
        this.agents.set('frontend', new FrontendAgent());
        this.agents.set('qa', new QAAgent());
        // this.agents.set('content', new ContentAgent()); // disabled
        this.agents.set('architect', new ArchitectAgent());
        this.agents.set('dba', new DBAAgent());
        this.agents.set('security', new SecurityAgent());
        this.agents.set('auditor', new AuditorAgent());
        this.agents.set('devops', new DevOpsAgent());
        this.scheduler = new SchedulerAgent(config.scheduler_interval_minutes || 15);
        this.agents.set('scheduler', this.scheduler);
    }

    getAgent(id: string): BaseAgent | undefined {
        return this.agents.get(id);
    }

    getAllAgentIds(): string[] {
        return Array.from(this.agents.keys());
    }

    /** Ensure the docs_cache table and task dependency columns exist (idempotent). */
    private async runMigrations(): Promise<void> {
        // docs_cache table
        try {
            await query(`
                CREATE TABLE IF NOT EXISTS docs_cache (
                    id          BIGSERIAL PRIMARY KEY,
                    library_id  VARCHAR(255) NOT NULL,
                    topic       VARCHAR(255) NOT NULL DEFAULT 'general',
                    content     TEXT NOT NULL,
                    tokens_est  INTEGER DEFAULT 0,
                    fetched_at  TIMESTAMPTZ DEFAULT NOW(),
                    UNIQUE(library_id, topic)
                );
                CREATE INDEX IF NOT EXISTS idx_docs_cache_lookup ON docs_cache(library_id, topic);
                CREATE INDEX IF NOT EXISTS idx_docs_cache_age    ON docs_cache(fetched_at DESC);
            `);
            console.log('[Migrations] docs_cache table ready');
        } catch (err) {
            console.warn('[Migrations] docs_cache setup:', (err as Error).message.split('\n')[0]);
        }

        // Dependency DAG columns on tasks table
        const dagColumns = [
            `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS depends_on TEXT[] DEFAULT '{}'`,
            `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS iteration INTEGER DEFAULT 0`,
            `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS max_iterations INTEGER DEFAULT 3`,
            `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS original_agent_id VARCHAR(50)`,
            `ALTER TABLE tasks ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`,
        ];
        for (const sql of dagColumns) {
            try {
                await query(sql);
            } catch (err) {
                console.warn('[Migrations] task column:', (err as Error).message.split('\n')[0]);
            }
        }
        try {
            await query(`CREATE INDEX IF NOT EXISTS idx_tasks_depends_on ON tasks USING GIN(depends_on)`);
            await query(`CREATE INDEX IF NOT EXISTS idx_tasks_updated_at ON tasks(updated_at)`);
        } catch { /* index may already exist */ }
        console.log('[Migrations] task dependency columns ready');

        // Add paused column to requests table for pause/resume support
        try {
            await query(`ALTER TABLE requests ADD COLUMN IF NOT EXISTS paused BOOLEAN DEFAULT FALSE`);
        } catch (err) {
            console.warn('[Migrations] paused column:', (err as Error).message.split('\n')[0]);
        }

        // Seed agent_state rows for new agents (idempotent)
        for (const agentId of ['architect', 'dba', 'security', 'auditor', 'devops']) {
            try {
                await query(
                    `INSERT INTO agent_state (agent_id, status, last_heartbeat)
                     VALUES ($1, 'idle', NOW())
                     ON CONFLICT (agent_id) DO NOTHING`,
                    [agentId]
                );
            } catch (err) {
                console.warn(`[Migrations] agent_state seed (${agentId}):`, (err as Error).message.split('\n')[0]);
            }
        }
    }

    /**
     * Check a request's pending tasks and dispatch any that are now unblocked
     * (all dependencies are done). Called after every task:completed event.
     */
    private async checkAndDispatchReady(requestId: string): Promise<void> {
        try {
            // 0. Check if request is paused — don't dispatch new tasks
            if (this.pausedRequests.has(requestId)) {
                console.log(`[Registry] Request ${requestId} is paused — skipping dispatch`);
                return;
            }
            // Also check DB paused flag (for persistence across restarts)
            const reqRow = await RequestsRepo.getById(requestId) as any;
            if (reqRow?.paused) {
                this.pausedRequests.add(requestId);
                return;
            }

            // 1. Cascade-fail tasks whose dependency has failed
            const failedDepTasks = await TasksRepo.getTasksWithFailedDeps(requestId);
            for (const task of failedDepTasks as any[]) {
                await TasksRepo.updateStatus(task.id, 'failed', { error: 'Dependency failed' });
                await this.audit.log({
                    agent_id: task.agent_id,
                    event_type: 'error',
                    request_id: requestId,
                    task_id: task.id,
                    message: 'Task cancelled: a required dependency failed',
                });
                // Recurse so their dependents also fail
                await this.checkAndDispatchReady(requestId);
                return;
            }

            // 1b. Cascade-cancel tasks whose dependency was cancelled
            const cancelledDepTasks = await query<any>(`
                SELECT t.* FROM tasks t
                WHERE t.request_id = $1
                  AND t.status = 'pending'
                  AND EXISTS (
                      SELECT 1 FROM tasks dep
                      WHERE dep.id::text = ANY(t.depends_on)
                        AND dep.status = 'cancelled'
                  )
            `, [requestId]);
            for (const task of cancelledDepTasks) {
                await TasksRepo.updateStatus(task.id, 'cancelled', { error: 'Dependency was cancelled' });
            }
            if (cancelledDepTasks.length > 0) {
                await this.checkAndDispatchReady(requestId);
                return;
            }

            // 2. Dispatch tasks that are now ready (all deps done)
            const readyTasks = await TasksRepo.getReadyTasks(requestId);

            // 2a. Audit veto — if auditor REJECTED, only dispatch next_agent_override
            const auditVeto = await this.getAuditVeto(requestId);

            for (const task of readyTasks as any[]) {
                // Skip tasks blocked by audit veto (only allow the override agent through)
                if (auditVeto && task.agent_id !== auditVeto.next_agent_override) {
                    console.log(`[Registry] Audit veto: blocking ${task.agent_id} dispatch — override: ${auditVeto.next_agent_override}`);
                    continue;
                }

                // Atomically claim the task (prevents double-dispatch)
                const claimed = await TasksRepo.atomicSetQueued(task.id);
                if (!claimed) continue;

                // Inject outputs from dependency tasks
                const enriched = await this.injectDepsOutput(claimed);

                const agent = this.agents.get(task.agent_id);
                if (agent) {
                    console.log(`[Registry] Dispatching unblocked task ${task.id} → ${task.agent_id}`);
                    // Run directly via queue — do NOT publish task:assigned here to avoid double-dispatch.
                    // The bus subscription for task:assigned handles only root tasks dispatched by Lead/delegate().
                    // Use task:dispatched for WebSocket broadcast only (no agent runs triggered).
                    setImmediate(() => this.taskQueue.run(task.agent_id, () => agent.run(enriched)));
                    await this.bus.publish('tasks', {
                        id: task.id,
                        type: 'task:dispatched',
                        payload: { task: enriched, target: task.agent_id },
                        source: 'lead' as any,
                    });
                } else {
                    console.warn(`[Registry] Agent ${task.agent_id} not found for task ${task.id}`);
                }
            }

            // 3. Close the request if all tasks finished
            const allTasks = await TasksRepo.getByRequest(requestId) as any[];
            if (allTasks.length > 0 && allTasks.every((t: any) => ['done', 'failed', 'cancelled'].includes(t.status))) {
                await RequestsRepo.updateStatus(requestId, 'done');
                console.log(`[Registry] Request ${requestId} completed`);
            }
        } catch (err) {
            console.error('[Registry] checkAndDispatchReady error:', (err as Error).message);
        }
    }

    /**
     * Check if the auditor has issued a REJECTED verdict with a next_agent_override.
     * Returns the override agent ID, or null if no veto is active.
     */
    private async getAuditVeto(requestId: string): Promise<{ next_agent_override: string } | null> {
        try {
            const rows = await query<any>(
                `SELECT input_data FROM tasks WHERE request_id = $1 AND agent_id = 'lead' LIMIT 1`,
                [requestId]
            );
            if (!rows.length) return null;
            const inputData = typeof rows[0].input_data === 'string'
                ? JSON.parse(rows[0].input_data) : rows[0].input_data;
            const wsSlug = inputData?.workspace_slug;
            if (!wsSlug) return null;

            const ws = new Workspace(wsSlug);
            const raw = await ws.readFile('global_state.json').catch(() => null);
            if (!raw) return null;
            const gs = JSON.parse(raw);
            if (gs.audit_result?.audit_status === 'REJECTED' && gs.audit_result?.next_agent_override) {
                return { next_agent_override: gs.audit_result.next_agent_override };
            }
            return null;
        } catch {
            return null;
        }
    }

    /** Inject outputs from completed dependency tasks into a task's input_data. */
    private async injectDepsOutput(task: Record<string, unknown>): Promise<Record<string, unknown>> {
        const deps = (task.depends_on as string[]) || [];
        if (!deps.length) return task;

        const depOutputs: Record<string, any> = {};
        for (const depId of deps) {
            const depTask = await TasksRepo.getById(depId) as any;
            if (depTask?.output_data) {
                // Parse if string
                const out = typeof depTask.output_data === 'string'
                    ? JSON.parse(depTask.output_data) : depTask.output_data;
                depOutputs[depTask.agent_id] = out;
            }
        }

        if (!Object.keys(depOutputs).length) return task;

        const inputData = (task.input_data as Record<string, unknown> | null) || {};
        const parsedInput = typeof inputData === 'string' ? JSON.parse(inputData as string) : inputData;
        return { ...task, input_data: { ...parsedInput, dependency_outputs: depOutputs } };
    }

    /** Background watcher: marks tasks stuck in 'working' as failed and unblocks dependents. */
    private startTimeoutWatcher(): void {
        const TIMEOUT_MINUTES = 30;  // Complex agents (frontend/backend) need up to 30 min for multi-batch generation
        const POLL_MS = 3 * 60 * 1000; // check every 3 minutes

        setInterval(async () => {
            try {
                const stuck = await TasksRepo.getStuckTasks(TIMEOUT_MINUTES) as any[];
                if (!stuck.length) return;

                console.warn(`[TimeoutWatcher] ${stuck.length} stuck tasks found`);
                const requestIds = new Set<string>();

                for (const task of stuck) {
                    console.warn(`[TimeoutWatcher] Timing out task ${task.id} (${task.agent_id}) — stuck ${TIMEOUT_MINUTES}min`);
                    await TasksRepo.updateStatus(task.id, 'failed', { error: `Timeout: no response after ${TIMEOUT_MINUTES} minutes` });
                    await this.audit.log({
                        agent_id: task.agent_id,
                        event_type: 'error',
                        request_id: task.request_id,
                        task_id: task.id,
                        message: `Task timed out after ${TIMEOUT_MINUTES} minutes`,
                    });
                    if (task.request_id) requestIds.add(task.request_id);
                }

                for (const rid of requestIds) {
                    await this.checkAndDispatchReady(rid);
                }
            } catch (err) {
                console.error('[TimeoutWatcher] Error:', (err as Error).message);
            }
        }, POLL_MS);
    }

    /**
     * Pre-warm the docs cache in the background.
     * For each library, if not cached (or stale), fetch from Context7.
     * Non-blocking: agents start immediately, docs are available within seconds.
     */
    private async prewarmDocs(): Promise<void> {
        const apiKey = process.env.CONTEXT7_API_KEY;
        if (!apiKey) {
            console.log('[Context7] CONTEXT7_API_KEY not set — skipping pre-warm');
            return;
        }

        console.log(`[Context7] Pre-warming ${PREWARM_LIBS.length} library docs...`);
        const c7 = getContext7Client();

        let hits = 0;
        let fetched = 0;
        let errors = 0;

        for (const [name, libId, topic] of PREWARM_LIBS) {
            try {
                // Check cache first
                const cached = await DocsCacheRepo.get(libId, 'general');
                if (cached) { hits++; continue; }

                // Fetch from Context7
                const docs = await c7.fetchDocs(libId, topic, 4000);
                if (docs && docs.length > 50) {
                    await DocsCacheRepo.upsert(libId, 'general', docs);
                    fetched++;
                    console.log(`[Context7] Cached ${name} (${Math.ceil(docs.length / 4)} est tokens)`);
                } else {
                    errors++;
                    console.warn(`[Context7] Empty/short response for ${name}`);
                }

                // Polite rate-limiting: 1 request/s
                await new Promise(r => setTimeout(r, 1000));
            } catch (err) {
                errors++;
                console.warn(`[Context7] Failed ${name}: ${(err as Error).message}`);
            }
        }

        console.log(`[Context7] Pre-warm done — ${hits} cache hits, ${fetched} fetched, ${errors} errors`);
    }

    /**
     * On startup: find all in-progress requests and re-dispatch any pending
     * tasks whose dependencies are already satisfied. Fixes tasks orphaned
     * by an orchestrator restart mid-flight.
     */
    private async recoverPendingTasks(): Promise<void> {
        try {
            const activeRequests = await RequestsRepo.getActive() as any[];
            if (!activeRequests.length) return;
            console.log(`[Registry] Recovering ${activeRequests.length} active requests...`);
            for (const req of activeRequests) {
                await this.checkAndDispatchReady(req.id);
            }
            console.log('[Registry] Recovery complete');
        } catch (err) {
            console.error('[Registry] recoverPendingTasks:', (err as Error).message);
        }
    }

    async start(): Promise<void> {
        console.log('[Registry] Starting agent registry...');

        // Apply DB migrations (creates docs_cache table etc.)
        await this.runMigrations();

        await this.bus.subscribe('requests', async (message) => {
            if (message.type === 'request:new') {
                await this.handleNewRequest(message.payload as any);
            }
        });

        await this.bus.subscribe('tasks', async (message) => {
            if (message.type === 'task:assigned') {
                const { task, target } = message.payload as any;
                const agent = this.agents.get(target);
                if (agent) {
                    setImmediate(() => this.taskQueue.run(target, () => agent.run(task)));
                }
            } else if (message.type === 'task:completed') {
                const { request_id } = message.payload as any;
                if (request_id) {
                    setImmediate(() => this.checkAndDispatchReady(request_id));
                }
            }
        });

        this.scheduler.start();
        this.startTimeoutWatcher();

        // Re-dispatch any tasks that were ready before restart
        this.recoverPendingTasks().catch(err =>
            console.error('[Registry] Recovery error:', err.message)
        );

        // Pre-warm Context7 docs in background (non-blocking)
        this.prewarmDocs().catch(err =>
            console.error('[Context7] Pre-warm error:', err.message)
        );

        console.log(`[Registry] All ${this.agents.size} agents registered and listening`);
    }

    async handleNewRequest(data: { source: string; content: string; channel_id?: string; user_id?: string; workspace_slug?: string }): Promise<any> {
        const request = await RequestsRepo.create(data);

        // Reuse existing workspace (continuation) or create a new one
        const isContinuation = !!data.workspace_slug;
        const workspaceSlug = isContinuation
            ? data.workspace_slug!
            : slugify(data.content, String(request.id).slice(-6));
        const workspace = new Workspace(workspaceSlug);
        await workspace.init();
        if (!isContinuation) await workspace.gitInit();

        await this.audit.log({
            agent_id: 'lead',
            event_type: 'user',
            request_id: request.id,
            message: `(${isContinuation ? 'continuation' : 'new request'}) workspace: ${workspaceSlug}`,
        });

        await RequestsRepo.updateStatus(request.id, 'analyzing', 'lead');

        const leadTask = await TasksRepo.create({
            request_id: request.id,
            agent_id: 'lead',
            type: 'analyze',
            description: data.content,
            input_data: {
                source: data.source,
                channel_id: data.channel_id,
                user_id: data.user_id,
                workspace_slug: workspaceSlug,
                workspace_path: workspace.displayPath,
                is_continuation: isContinuation,
            },
        });

        const lead = this.agents.get('lead')!;
        setImmediate(() => this.taskQueue.run('lead', () => lead.run(leadTask)));

        return request;
    }

    /** Returns current queue depth per agent (for the health endpoint). */
    getQueueStats(): Record<string, number> {
        return this.taskQueue.getStats();
    }

    /** Cancel all pending/in-progress tasks for a request. */
    async cancelRequest(requestId: string): Promise<void> {
        // Mark all pending/queued tasks as cancelled
        await query(
            `UPDATE tasks SET status = 'cancelled', updated_at = NOW()
             WHERE request_id = $1 AND status IN ('pending', 'queued')`,
            [requestId]
        );
        // Abort in-flight tasks
        for (const agent of this.agents.values()) {
            agent.abort(requestId);
        }
        // Mark the request itself as cancelled
        await RequestsRepo.updateStatus(requestId, 'cancelled');
        console.log(`[Registry] Request ${requestId} cancelled`);
    }

    /** Pause a request — prevent new task dispatches. */
    async pauseRequest(requestId: string): Promise<void> {
        this.pausedRequests.add(requestId);
        await query(`UPDATE requests SET paused = TRUE WHERE id = $1`, [requestId]);
        console.log(`[Registry] Request ${requestId} paused`);
    }

    /** Resume a paused request — dispatch any pending tasks. */
    async resumeRequest(requestId: string): Promise<void> {
        this.pausedRequests.delete(requestId);
        await query(`UPDATE requests SET paused = FALSE WHERE id = $1`, [requestId]);
        console.log(`[Registry] Request ${requestId} resumed`);
        await this.checkAndDispatchReady(requestId);
    }

    stop(): void {
        this.scheduler.stop();
        console.log('[Registry] Stopped');
    }
}
