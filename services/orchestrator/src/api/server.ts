import express from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import { AgentRegistry } from '../agents/agent-registry';
import { RequestsRepo, TasksRepo, ActivityLogRepo, AgentStateRepo, AgentMessagesRepo, TraceRepo, LinkedInPostsRepo } from '../db/repositories';
import { healthCheck as dbHealthCheck } from '../db/client';
import { getBus } from '../bus/redis-bus';
import { loadConfig } from '../config/loader';
import { getLLMPoolStats, routeLLMDirect } from '../agents/llm-router';
import { apiKeyAuth } from '../middleware/auth';
import { rateLimiter } from '../middleware/rateLimit';

const execAsync = promisify(exec);

// Track deployed workspaces: slug → { port, container, url }
const deployedWorkspaces = new Map<string, { port: number; container: string; url: string }>();
const DEPLOY_PORT_START = 4000;
const DEPLOY_PORT_END = 4999;
const WORKSPACES_ROOT = '/opt/theoffice/workspaces';
// Host path to workspaces (needed because docker build runs on host, not inside container)
const HOST_WORKSPACES_PATH = process.env.HOST_WORKSPACES_PATH || '/opt/theoffice/workspaces';
const DEPLOY_HOST = process.env.DEPLOY_HOST || 'localhost';

function getNextFreePort(): number {
    const used = new Set([...deployedWorkspaces.values()].map(d => d.port));
    for (let p = DEPLOY_PORT_START; p <= DEPLOY_PORT_END; p++) {
        if (!used.has(p)) return p;
    }
    throw new Error('No free deploy ports available (4000-4999 exhausted)');
}

export function createServer(registry: AgentRegistry) {
    const app = express();
    // Solo aceptar requests de la red interna Docker
    app.use(cors({ origin: false }));
    app.use(express.json({ limit: '1mb' }));
    app.use(apiKeyAuth);
    app.use(rateLimiter(10, 60_000)); // 10 requests por minuto por IP

    const server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: '/ws' });
    const clients = new Set<WebSocket>();

    wss.on('connection', (ws) => {
        clients.add(ws);
        console.log(`[WS] Client connected (${clients.size} total)`);

        ws.on('close', () => {
            clients.delete(ws);
            console.log(`[WS] Client disconnected (${clients.size} total)`);
        });
    });

    function broadcast(event: { type: string; data: unknown }) {
        const msg = JSON.stringify(event);
        clients.forEach(ws => {
            if (ws.readyState === WebSocket.OPEN) ws.send(msg);
        });
    }

    const bus = getBus();
    ['audit', 'agent_state', 'tasks', 'responses'].forEach(channel => {
        bus.subscribe(channel, (message) => {
            broadcast({ type: channel, data: message });
        });
    });

    app.get('/api/health', async (_req, res) => {
        const [dbOk, redisOk, agentStates] = await Promise.all([
            dbHealthCheck(),
            bus.healthCheck(),
            AgentStateRepo.getAll().catch(() => []),
        ]);

        const llmPools = getLLMPoolStats();
        const queueStats = registry.getQueueStats();

        // Summarize agent states
        const agentSummary = (agentStates as any[]).reduce((acc: Record<string, string>, a: any) => {
            acc[a.agent_id] = a.status;
            return acc;
        }, {});

        const overallStatus = dbOk && redisOk ? 'healthy' : 'degraded';

        res.json({
            status: overallStatus,
            services: {
                database: dbOk,
                redis: redisOk,
            },
            llm: llmPools,
            agents: agentSummary,
            queue: queueStats,
            timestamp: new Date().toISOString(),
            uptime_s: Math.floor(process.uptime()),
        });
    });

    app.get('/api/agents', async (_req, res) => {
        const states = await AgentStateRepo.getAll();
        const config = loadConfig();
        const agents = states.map((state: any) => ({
            ...state,
            config: config.agents[state.agent_id],
        }));
        res.json(agents);
    });

    app.get('/api/agents/:id', async (req, res) => {
        const state = await AgentStateRepo.getById(req.params.id);
        if (!state) return res.status(404).json({ error: 'Agent not found' });
        const config = loadConfig();
        res.json({ ...state, config: config.agents[req.params.id] });
    });

    app.post('/api/requests', async (req, res) => {
        try {
            const { content, source = 'api', workspace_slug } = req.body;
            if (!content) return res.status(400).json({ error: 'content is required' });

            const request = await registry.handleNewRequest({ source, content, workspace_slug });
            res.status(201).json(request);
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.get('/api/requests', async (_req, res) => {
        const requests = await RequestsRepo.getRecent(50);
        res.json(requests);
    });

    app.get('/api/requests/active', async (_req, res) => {
        const requests = await RequestsRepo.getActive();
        res.json(requests);
    });

    app.get('/api/requests/:id', async (req, res) => {
        const request = await RequestsRepo.getById(req.params.id);
        if (!request) return res.status(404).json({ error: 'Request not found' });
        const tasks = await TasksRepo.getByRequest(req.params.id);
        res.json({ ...request, tasks });
    });

    // ── Cancel ALL active requests at once ───────────────────────────────
    app.post('/api/requests/cancel-all', async (req, res) => {
        try {
            const active = await RequestsRepo.getActive() as any[];
            await Promise.all(active.map(r => registry.cancelRequest(r.id)));
            console.log(`[CancelAll] Cancelled ${active.length} active request(s)`);
            res.json({ ok: true, cancelled: active.length });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    // ── Cancel / Pause / Resume a request ────────────────────────────────
    app.post('/api/requests/:id/cancel', async (req, res) => {
        try {
            await registry.cancelRequest(req.params.id);
            res.json({ ok: true, message: 'Request cancelled' });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.post('/api/requests/:id/pause', async (req, res) => {
        try {
            await registry.pauseRequest(req.params.id);
            res.json({ ok: true, message: 'Request paused' });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.post('/api/requests/:id/resume', async (req, res) => {
        try {
            await registry.resumeRequest(req.params.id);
            res.json({ ok: true, message: 'Request resumed' });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    // ── Trace: árbol completo de un request ──────────────────────────────
    app.get('/api/requests/:id/trace', async (req, res) => {
        try {
            const trace = await TraceRepo.getFullTrace(req.params.id);
            if (!trace) return res.status(404).json({ error: 'Request not found' });

            // Enriquecer tasks con config del agente
            const config = loadConfig();
            const tasks = (trace.tasks as Array<Record<string, unknown>>).map(task => ({
                ...task,
                agent_config: config.agents[task.agent_id as string]
                    ? {
                        name: config.agents[task.agent_id as string].name,
                        color: config.agents[task.agent_id as string].color,
                        role: config.agents[task.agent_id as string].role,
                    }
                    : null,
                // Calcular duración
                duration_ms: task.completed_at && task.created_at
                    ? new Date(task.completed_at as string).getTime() - new Date(task.created_at as string).getTime()
                    : null,
            }));

            res.json({ ...trace, tasks });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.get('/api/activity', async (req, res) => {
        const limit = parseInt(req.query.limit as string) || 100;
        const logs = await ActivityLogRepo.getRecent(limit);
        res.json(logs);
    });

    app.get('/api/activity/:agentId', async (req, res) => {
        const logs = await ActivityLogRepo.getByAgent(req.params.agentId);
        res.json(logs);
    });

    app.get('/api/messages', async (req, res) => {
        const limit = parseInt(req.query.limit as string) || 100;
        const messages = await AgentMessagesRepo.getRecent(limit);
        res.json(messages);
    });

    app.get('/api/stats', async (_req, res) => {
        const [requestStats, activityStats, agentStates] = await Promise.all([
            RequestsRepo.getStats(),
            ActivityLogRepo.getStats(),
            AgentStateRepo.getAll(),
        ]);
        res.json({
            requests: requestStats,
            activity: activityStats,
            agents: agentStates,
            timestamp: new Date().toISOString(),
        });
    });

    // ── LinkedIn Posts ────────────────────────────────────────────────────
    app.get('/api/linkedin', async (req, res) => {
        const limit = parseInt(req.query.limit as string) || 20;
        const posts = await LinkedInPostsRepo.getRecent(limit);
        res.json(posts);
    });

    // ── Reset: wipe all requests, tasks and logs ──────────────────────────
    app.post('/api/reset', async (_req, res) => {
        try {
            const { pool } = await import('../db/client');
            await pool.query('BEGIN');
            // CASCADE handles agent_state FK (current_task_id → tasks); we re-seed below
            await pool.query('TRUNCATE TABLE activity_log, agent_context, agent_messages, linkedin_posts, tasks, requests RESTART IDENTITY CASCADE');
            // Re-seed / reset agent_state rows (CASCADE may have wiped them)
            const agentIds = ['lead','backend','frontend','qa','architect','dba','security','auditor','devops','scheduler'];
            for (const agentId of agentIds) {
                await pool.query(
                    `INSERT INTO agent_state (agent_id, status, last_heartbeat)
                     VALUES ($1, 'idle', NOW())
                     ON CONFLICT (agent_id) DO UPDATE SET status = 'idle', current_task_id = NULL, last_heartbeat = NOW()`,
                    [agentId]
                );
            }
            await pool.query('COMMIT');
            console.log('[Reset] All data wiped by user request');
            // Broadcast state refresh
            const states = await AgentStateRepo.getAll();
            states.forEach((s: any) => {
                bus.publish('agent_state', {
                    id: `reset-${s.agent_id}`,
                    type: 'agent_state',
                    payload: { agent_id: s.agent_id, status: 'idle' },
                    source: 'system',
                });
            });
            res.json({ ok: true, message: 'All requests, tasks and logs cleared' });
        } catch (err) {
            await (await import('../db/client')).pool.query('ROLLBACK').catch(() => {});
            console.error('[Reset] Failed:', (err as Error).message);
            res.status(500).json({ error: (err as Error).message });
        }
    });

    // ── Deploy: build & run a workspace as a Docker container ────────────
    app.get('/api/requests/:id/deploy', (req, res) => {
        // Return current deploy status for this request
        // The workspace_slug is derived the same way the frontend does it
        const reqId = req.params.id;
        // Find any deployed workspace matching this request id suffix
        for (const [slug, info] of deployedWorkspaces.entries()) {
            if (slug.endsWith(reqId.slice(-6))) {
                return res.json({ deployed: true, ...info });
            }
        }
        res.json({ deployed: false });
    });

    app.post('/api/requests/:id/deploy', async (req, res) => {
        try {
            const { workspace_slug } = req.body;
            if (!workspace_slug) return res.status(400).json({ error: 'workspace_slug is required' });

            // Validate slug (alphanumeric + hyphens only)
            if (!/^[a-z0-9-]+$/.test(workspace_slug)) {
                return res.status(400).json({ error: 'Invalid workspace_slug format' });
            }

            const workspacePath = path.join(WORKSPACES_ROOT, workspace_slug);
            const dockerfilePath = path.join(workspacePath, 'Dockerfile');

            try {
                await fs.access(dockerfilePath);
            } catch {
                return res.status(400).json({
                    error: 'No Dockerfile found in workspace. The DevOps agent must generate it first.',
                    workspace: workspace_slug,
                });
            }

            // Container name safe for docker
            const containerName = `theoffice-${workspace_slug}`.substring(0, 63).replace(/[^a-z0-9-]/g, '-');
            const imageName = containerName;

            // Kill existing container if running
            await execAsync(`docker rm -f ${containerName} 2>/dev/null || true`).catch(() => {});

            // Use the already-deployed port if exists, otherwise pick a new one
            let port: number;
            if (deployedWorkspaces.has(workspace_slug)) {
                port = deployedWorkspaces.get(workspace_slug)!.port;
            } else {
                port = getNextFreePort();
            }

            // Host path to workspace context (for docker build running on host daemon)
            const hostWorkspacePath = path.join(HOST_WORKSPACES_PATH, workspace_slug);

            console.log(`[Deploy] Building ${imageName} from ${hostWorkspacePath} on port ${port}`);
            await execAsync(`docker build -t ${imageName} ${hostWorkspacePath}`, { timeout: 180_000 });
            await execAsync(`docker run -d --restart=unless-stopped -p ${port}:3000 --name ${containerName} ${imageName}`, { timeout: 30_000 });

            const url = `http://${DEPLOY_HOST}:${port}`;
            deployedWorkspaces.set(workspace_slug, { port, container: containerName, url });

            console.log(`[Deploy] Running at ${url}`);
            res.json({ ok: true, url, port, container: containerName, workspace: workspace_slug });
        } catch (err) {
            console.error('[Deploy] Error:', (err as Error).message);
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.delete('/api/requests/:id/deploy', async (req, res) => {
        try {
            const { workspace_slug } = req.body;
            if (!workspace_slug) return res.status(400).json({ error: 'workspace_slug is required' });
            const info = deployedWorkspaces.get(workspace_slug);
            if (!info) return res.status(404).json({ error: 'Not deployed' });
            await execAsync(`docker rm -f ${info.container} 2>/dev/null || true`).catch(() => {});
            deployedWorkspaces.delete(workspace_slug);
            res.json({ ok: true, message: 'Container stopped' });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    // In-memory chat history per session (keyed by session token / IP — simple approach)
    const chatHistories = new Map<string, Array<{ role: string; content: string }>>();

    // ── Open Q&A chat — conversational, no pipeline, answers anything ─────────
    app.post('/api/ask', async (req, res) => {
        try {
            const { question, workspace_slug, history } = req.body;
            if (!question) return res.status(400).json({ error: 'question required' });

            // Build workspace context (injected as system knowledge, not required)
            const parts: string[] = [];
            const wsSlug: string | null = workspace_slug || null;
            if (wsSlug) {
                const { getWorkspace } = await import('../tools/workspace');
                const ws = getWorkspace(wsSlug);
                for (const f of ['README.md', 'PROJECT_MANIFEST.json', 'AUDIT_REPORT.md', 'global_state.json']) {
                    try {
                        const content = await ws.readFile(f);
                        parts.push(`### ${f}\n${content.substring(0, 1500)}`);
                    } catch {}
                }
            }

            const deployedList = [...deployedWorkspaces.entries()]
                .map(([slug, info]) => `- **${slug}**: ${info.url}`)
                .join('\n');
            if (deployedList) parts.push(`### URLs desplegadas\n${deployedList}`);

            const recentReqs = await RequestsRepo.getRecent(5) as any[];
            if (recentReqs.length) {
                parts.push(`### Proyectos recientes\n` + recentReqs
                    .map(r => `- [${r.status}] ${r.content.substring(0, 80)}`)
                    .join('\n'));
            }

            const systemPrompt = `Eres un asistente de desarrollo de software inteligente y conversacional integrado en TheOffice,
un sistema multi-agente de IA. Podés responder CUALQUIER pregunta: programación, arquitectura, DevOps,
conceptos técnicos, estado del proyecto, comandos, URLs, debugging, mejores prácticas, etc.

No estás limitado al contexto del proyecto — si alguien pregunta algo general de tecnología, respondés
con todo tu conocimiento. Si el contexto del proyecto es relevante, lo usás; si no, respondés igual.

Sos directo, práctico y conversacional. Respondés en el mismo idioma que usa el usuario.
${parts.length ? `\n## Contexto del proyecto disponible:\n${parts.join('\n\n')}` : ''}`;

            // Use provided history for multi-turn conversation
            const messages: Array<{ role: string; content: string }> = [
                ...(Array.isArray(history) ? history.slice(-10) : []),
                { role: 'user', content: question },
            ];

            // Try Claude first, fall back to DeepSeek if unavailable
            let response;
            try {
                response = await routeLLMDirect(systemPrompt, messages, 'claude-sonnet-4-6', 2048);
            } catch (primaryErr) {
                const msg = (primaryErr as Error).message;
                if (msg.includes('credit') || msg.includes('429') || msg.includes('400')) {
                    response = await routeLLMDirect(systemPrompt, messages, 'deepseek-chat', 2048);
                } else {
                    throw primaryErr;
                }
            }
            res.json({ answer: response.content, tokens: response.tokens_input + response.tokens_output });
        } catch (err) {
            res.status(500).json({ error: (err as Error).message });
        }
    });

    app.get('/api/config', (_req, res) => {
        const config = loadConfig();
        const safeConfig = {
            agents: Object.fromEntries(
                Object.entries(config.agents).map(([id, agent]) => [id, {
                    name: agent.name,
                    role: agent.role,
                    model: agent.model,
                    avatar: agent.avatar,
                    color: agent.color,
                    position: agent.position,
                    can_delegate_to: agent.can_delegate_to,
                }])
            ),
            cost_per_million_tokens: config.cost_per_million_tokens,
        };
        res.json(safeConfig);
    });

    return { app, server, wss };
}
