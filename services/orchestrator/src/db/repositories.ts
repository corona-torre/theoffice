import { query, queryOne } from './client';
import { v4 as uuidv4 } from 'uuid';

export const RequestsRepo = {
    async create(data: { source: string; content: string; channel_id?: string; user_id?: string; priority?: number }) {
        const id = uuidv4();
        const rows = await query(
            `INSERT INTO requests (id, source, content, channel_id, user_id, priority)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [id, data.source, data.content, data.channel_id || null, data.user_id || null, data.priority || 5]
        );
        return rows[0];
    },

    async updateStatus(id: string, status: string, assigned_to?: string) {
        await query(
            `UPDATE requests SET status = $2, assigned_to = COALESCE($3, assigned_to), updated_at = NOW() WHERE id = $1`,
            [id, status, assigned_to || null]
        );
    },

    async getById(id: string) {
        return queryOne('SELECT * FROM requests WHERE id = $1', [id]);
    },

    async getActive() {
        return query("SELECT * FROM requests WHERE status NOT IN ('done', 'failed') ORDER BY priority ASC, created_at ASC");
    },

    async getRecent(limit = 50) {
        return query('SELECT * FROM requests ORDER BY created_at DESC LIMIT $1', [limit]);
    },

    async getStats() {
        return queryOne(`
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'done') as completed,
        COUNT(*) FILTER (WHERE status = 'failed') as failed,
        COUNT(*) FILTER (WHERE status NOT IN ('done', 'failed')) as active
      FROM requests
    `);
    }
};

export const TasksRepo = {
    async create(data: { request_id: string; agent_id: string; type: string; description: string; input_data?: any; parent_task_id?: string }) {
        return TasksRepo.createWithDeps(data);
    },

    async createWithDeps(data: {
        request_id: string; agent_id: string; type: string; description: string;
        input_data?: any; parent_task_id?: string;
        depends_on?: string[]; iteration?: number; max_iterations?: number; original_agent_id?: string;
    }) {
        const id = uuidv4();
        const rows = await query(
            `INSERT INTO tasks (id, request_id, agent_id, type, description, input_data, parent_task_id,
                                depends_on, iteration, max_iterations, original_agent_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
            [
                id, data.request_id, data.agent_id, data.type, data.description,
                data.input_data ? JSON.stringify(data.input_data) : null,
                data.parent_task_id || null,
                data.depends_on || [],
                data.iteration ?? 0,
                data.max_iterations ?? 3,
                data.original_agent_id || null,
            ]
        );
        return rows[0];
    },

    async updateStatus(id: string, status: string, output_data?: any) {
        const setCompleted = ['done', 'failed'].includes(status);
        await query(
            `UPDATE tasks SET status = $2,
                output_data = COALESCE($3, output_data),
                completed_at = ${setCompleted ? 'NOW()' : 'completed_at'},
                updated_at = NOW()
             WHERE id = $1`,
            [id, status, output_data ? JSON.stringify(output_data) : null]
        );
    },

    async getById(id: string) {
        const rows = await query('SELECT * FROM tasks WHERE id = $1', [id]);
        return (rows as any[])[0] || null;
    },

    async getByAgent(agentId: string) {
        return query("SELECT * FROM tasks WHERE agent_id = $1 AND status NOT IN ('done', 'failed') ORDER BY created_at ASC", [agentId]);
    },

    async getByRequest(requestId: string) {
        return query('SELECT * FROM tasks WHERE request_id = $1 ORDER BY created_at ASC', [requestId]);
    },

    async getPending() {
        return query("SELECT * FROM tasks WHERE status = 'pending' ORDER BY created_at ASC");
    },

    /** Tasks that are pending and all their dependencies are done. */
    async getReadyTasks(requestId: string) {
        return query(
            `SELECT t.* FROM tasks t
             WHERE t.request_id = $1
               AND t.status = 'pending'
               AND NOT EXISTS (
                   SELECT 1 FROM tasks dep
                   WHERE dep.id::text = ANY(t.depends_on)
                     AND dep.status != 'done'
               )`,
            [requestId]
        );
    },

    /** Tasks that are pending/queued but have at least one failed dependency. */
    async getTasksWithFailedDeps(requestId: string) {
        return query(
            `SELECT t.* FROM tasks t
             WHERE t.request_id = $1
               AND t.status IN ('pending', 'queued')
               AND EXISTS (
                   SELECT 1 FROM tasks dep
                   WHERE dep.id::text = ANY(t.depends_on)
                     AND dep.status = 'failed'
               )`,
            [requestId]
        );
    },

    /** Tasks stuck in 'working' state for more than N minutes. */
    async getStuckTasks(minutes: number) {
        const m = Math.floor(minutes);
        return query(
            `SELECT * FROM tasks
             WHERE status = 'working'
               AND updated_at < NOW() - INTERVAL '${m} minutes'`
        );
    },

    /** Atomically claim a pending task by setting it to 'queued'. Returns null if already taken. */
    async atomicSetQueued(taskId: string) {
        const rows = await query(
            `UPDATE tasks SET status = 'queued', updated_at = NOW()
             WHERE id = $1 AND status = 'pending'
             RETURNING *`,
            [taskId]
        );
        return (rows as any[])[0] || null;
    },
};

export const ActivityLogRepo = {
    async insert(data: { agent_id: string; event_type: string; request_id?: string; task_id?: string; message?: string; metadata?: any; tokens_input?: number; tokens_output?: number; cost_usd?: number }) {
        const rows = await query(
            `INSERT INTO activity_log (agent_id, event_type, request_id, task_id, message, metadata, tokens_input, tokens_output, cost_usd)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [data.agent_id, data.event_type, data.request_id || null, data.task_id || null, data.message || null, data.metadata ? JSON.stringify(data.metadata) : null, data.tokens_input || 0, data.tokens_output || 0, data.cost_usd || 0]
        );
        return rows[0];
    },

    async getRecent(limit = 100) {
        return query('SELECT * FROM activity_log ORDER BY timestamp DESC LIMIT $1', [limit]);
    },

    async getByAgent(agentId: string, limit = 50) {
        return query('SELECT * FROM activity_log WHERE agent_id = $1 ORDER BY timestamp DESC LIMIT $2', [agentId, limit]);
    },

    async getStats() {
        return queryOne(`
      SELECT
        COUNT(*) as total_events,
        SUM(tokens_input + tokens_output) as total_tokens,
        SUM(cost_usd) as total_cost
      FROM activity_log
    `);
    }
};

export const AgentStateRepo = {
    async update(agentId: string, data: { status?: string; current_task_id?: string | null; metadata?: any }) {
        const sets: string[] = ['last_heartbeat = NOW()'];
        const params: any[] = [agentId];
        let idx = 2;

        if (data.status) {
            sets.push(`status = $${idx++}`);
            params.push(data.status);
        }
        if (data.current_task_id !== undefined) {
            sets.push(`current_task_id = $${idx++}`);
            params.push(data.current_task_id);
        }
        if (data.metadata) {
            sets.push(`metadata = $${idx++}`);
            params.push(JSON.stringify(data.metadata));
        }

        await query(`UPDATE agent_state SET ${sets.join(', ')} WHERE agent_id = $1`, params);
    },

    async incrementStats(agentId: string, tokens: number, cost: number, taskCompleted: boolean) {
        await query(
            `UPDATE agent_state SET
        total_tokens = total_tokens + $2,
        total_cost = total_cost + $3,
        tasks_completed = tasks_completed + $4,
        last_heartbeat = NOW()
       WHERE agent_id = $1`,
            [agentId, tokens, cost, taskCompleted ? 1 : 0]
        );
    },

    async getAll() {
        return query('SELECT * FROM agent_state ORDER BY agent_id');
    },

    async getById(agentId: string) {
        return queryOne('SELECT * FROM agent_state WHERE agent_id = $1', [agentId]);
    }
};

export const AgentMessagesRepo = {
    async insert(data: { from_agent: string; to_agent: string; message_type: string; content: string; task_id?: string; request_id?: string; metadata?: any }) {
        const rows = await query(
            `INSERT INTO agent_messages (from_agent, to_agent, message_type, content, task_id, request_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [data.from_agent, data.to_agent, data.message_type, data.content, data.task_id || null, data.request_id || null, data.metadata ? JSON.stringify(data.metadata) : null]
        );
        return rows[0];
    },

    async getRecent(limit = 100) {
        return query('SELECT * FROM agent_messages ORDER BY timestamp DESC LIMIT $1', [limit]);
    },

    async getByTask(taskId: string) {
        return query('SELECT * FROM agent_messages WHERE task_id = $1 ORDER BY timestamp ASC', [taskId]);
    },

    async getByRequest(requestId: string) {
        return query('SELECT * FROM agent_messages WHERE request_id = $1 ORDER BY timestamp ASC', [requestId]);
    }
};

// ── Agent Context Memory ───────────────────────────────────────────────────
export interface ContextMessage {
    role: 'user' | 'assistant';
    content: string;
}

const CONTEXT_MAX_HISTORY = 20;

export const ContextRepo = {
    async getHistory(agentId: string, requestId: string): Promise<ContextMessage[]> {
        const rows = await query<{ role: string; content: string }>(
            `SELECT role, content
             FROM agent_context
             WHERE agent_id = $1 AND request_id = $2
             ORDER BY seq ASC
             LIMIT $3`,
            [agentId, requestId, CONTEXT_MAX_HISTORY]
        );
        return rows as ContextMessage[];
    },

    async appendMessages(agentId: string, requestId: string, messages: ContextMessage[]): Promise<void> {
        // Obtener el último seq para este agente+request
        const last = await queryOne<{ max_seq: number }>(
            `SELECT COALESCE(MAX(seq), -1) AS max_seq
             FROM agent_context
             WHERE agent_id = $1 AND request_id = $2`,
            [agentId, requestId]
        );
        let seq = (last?.max_seq ?? -1) + 1;

        for (const msg of messages) {
            await query(
                `INSERT INTO agent_context (agent_id, request_id, role, content, seq)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (agent_id, request_id, seq) DO NOTHING`,
                [agentId, requestId, msg.role, msg.content, seq++]
            );
        }
    },
};

// ── LinkedIn Posts ─────────────────────────────────────────────────────────
export const LinkedInPostsRepo = {
    async save(data: {
        task_id?: string;
        request_id?: string;
        content: string;
        hashtags?: string[];
        linkedin_post_id?: string;
        status: 'draft' | 'published' | 'failed';
        error_message?: string;
    }) {
        const rows = await query(
            `INSERT INTO linkedin_posts
                (task_id, request_id, content, hashtags, linkedin_post_id, status, error_message, published_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
                data.task_id || null,
                data.request_id || null,
                data.content,
                JSON.stringify(data.hashtags || []),
                data.linkedin_post_id || null,
                data.status,
                data.error_message || null,
                data.status === 'published' ? new Date() : null,
            ]
        );
        return rows[0];
    },

    async getRecent(limit = 20) {
        return query('SELECT * FROM linkedin_posts ORDER BY created_at DESC LIMIT $1', [limit]);
    },

    async getByRequest(requestId: string) {
        return query('SELECT * FROM linkedin_posts WHERE request_id = $1 ORDER BY created_at ASC', [requestId]);
    },
};

// ── Docs Cache (Context7) ─────────────────────────────────────────────────
const DOCS_TTL_HOURS = 48;

export const DocsCacheRepo = {
    /** Returns cached docs if fresh enough, null if stale or missing. */
    async get(libraryId: string, topic: string): Promise<string | null> {
        const row = await queryOne<{ content: string; fetched_at: string }>(
            `SELECT content, fetched_at FROM docs_cache WHERE library_id = $1 AND topic = $2`,
            [libraryId, topic],
        );
        if (!row) return null;
        const ageHours = (Date.now() - new Date(row.fetched_at).getTime()) / 3_600_000;
        return ageHours < DOCS_TTL_HOURS ? row.content : null;
    },

    /** Insert or refresh cached docs. */
    async upsert(libraryId: string, topic: string, content: string): Promise<void> {
        const tokensEst = Math.ceil(content.length / 4);
        await query(
            `INSERT INTO docs_cache (library_id, topic, content, tokens_est, fetched_at)
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (library_id, topic)
             DO UPDATE SET content = EXCLUDED.content, tokens_est = EXCLUDED.tokens_est, fetched_at = NOW()`,
            [libraryId, topic, content, tokensEst],
        );
    },

    /** Return all fresh docs for a list of library IDs (topic = 'general'). */
    async batchGet(libraryIds: string[]): Promise<Record<string, string>> {
        if (!libraryIds.length) return {};
        const rows = await query<{ library_id: string; content: string; fetched_at: string }>(
            `SELECT library_id, content, fetched_at FROM docs_cache WHERE library_id = ANY($1) AND topic = 'general'`,
            [libraryIds],
        );
        const result: Record<string, string> = {};
        const now = Date.now();
        for (const row of rows) {
            const ageHours = (now - new Date(row.fetched_at).getTime()) / 3_600_000;
            if (ageHours < DOCS_TTL_HOURS) result[row.library_id] = row.content;
        }
        return result;
    },
};

// ── Request Trace ──────────────────────────────────────────────────────────
export const TraceRepo = {
    async getFullTrace(requestId: string) {
        const request = await RequestsRepo.getById(requestId);
        if (!request) return null;

        // Tasks con actividad y mensajes
        const tasks = await query(
            `SELECT t.*,
                    COALESCE(
                        json_agg(DISTINCT al.*) FILTER (WHERE al.id IS NOT NULL),
                        '[]'
                    ) AS activity,
                    COALESCE(
                        json_agg(DISTINCT am.*) FILTER (WHERE am.id IS NOT NULL),
                        '[]'
                    ) AS messages
             FROM tasks t
             LEFT JOIN activity_log al ON al.task_id = t.id
             LEFT JOIN agent_messages am ON am.task_id = t.id
             WHERE t.request_id = $1
             GROUP BY t.id
             ORDER BY t.created_at ASC`,
            [requestId]
        );

        // Timeline global del request
        const timeline = await query(
            `SELECT * FROM activity_log
             WHERE request_id = $1
             ORDER BY timestamp ASC`,
            [requestId]
        );

        // Summary
        const summary = await queryOne<{
            total_tasks: number;
            total_tokens: number;
            total_cost: number;
        }>(
            `SELECT
                COUNT(DISTINCT t.id)                        AS total_tasks,
                COALESCE(SUM(al.tokens_input + al.tokens_output), 0)  AS total_tokens,
                COALESCE(SUM(al.cost_usd), 0)               AS total_cost
             FROM tasks t
             LEFT JOIN activity_log al ON al.task_id = t.id
             WHERE t.request_id = $1`,
            [requestId]
        );

        return { request, tasks, timeline, summary };
    },
};
