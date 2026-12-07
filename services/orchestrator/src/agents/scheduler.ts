import { BaseAgent } from './base-agent';
import { TasksRepo, RequestsRepo } from '../db/repositories';
import { getAuditLogger } from '../audit/audit-logger';

export class SchedulerAgent extends BaseAgent {
    private intervalHandle: NodeJS.Timeout | null = null;
    private intervalMs: number;

    constructor(intervalMinutes = 15) {
        super('scheduler');
        this.intervalMs = intervalMinutes * 60 * 1000;
    }

    async processTask(task: Record<string, unknown>): Promise<string> {
        const inputData = task.input_data as Record<string, unknown> | undefined;

        const prompt = `
Eres el scheduler del equipo. Analiza el estado actual de la cola:

Tareas pendientes: ${inputData?.pending_count || 0}
Tareas activas: ${inputData?.active_count || 0}
Requests sin procesar: ${inputData?.unprocessed_requests || 0}

Detalle tareas pendientes:
${(inputData?.pending_tasks as Array<{ agent_id: string; description: string }>)
    ?.map(t => `- [${t.agent_id}] ${t.description.substring(0, 80)}`)
    .join('\n') || 'Ninguna'}

Decide:
1. ¿Hay tareas estancadas que escalar?
2. ¿Hay requests sin atender?
3. ¿Estado general del equipo?

Responde en JSON:
{
  "status": "healthy|warning|critical",
  "actions": [{ "type": "escalate|reassign|notify", "task_id": "...", "reason": "..." }],
  "summary": "resumen del estado"
}
`;

        const response = await this.think(prompt);

        try {
            const parsed = JSON.parse(response.content.replace(/```json?\n?/g, '').replace(/```/g, '').trim());

            if (parsed.actions) {
                for (const action of parsed.actions) {
                    if (action.type === 'escalate' && this.config.can_delegate_to.includes('lead')) {
                        await this.delegate(
                            'lead',
                            `[ESCALATION] ${action.reason}`,
                            task.request_id as string || '',
                            { escalated_task_id: action.task_id },
                            'escalate'
                        );
                    }
                }
            }

            return parsed.summary || response.content;
        } catch {
            return response.content;
        }
    }

    async runScheduledCheck(): Promise<void> {
        const audit = getAuditLogger();
        try {
            const pendingTasks = await TasksRepo.getPending();
            const activeRequests = await RequestsRepo.getActive();

            await audit.log({
                agent_id: this.id,
                event_type: 'heartbeat',
                message: `Scheduled check: ${pendingTasks.length} pending, ${activeRequests.length} active requests`,
            });

            if (pendingTasks.length === 0 && activeRequests.length === 0) {
                await audit.log({
                    agent_id: this.id,
                    event_type: 'done',
                    message: 'HEARTBEAT_OK',
                });
                return;
            }

            await this.updateState('working');

            const virtualTask: Record<string, unknown> = {
                id: 'scheduler-check',
                request_id: null,
                description: 'Scheduled queue check',
                input_data: {
                    pending_count: pendingTasks.length,
                    active_count: activeRequests.length,
                    unprocessed_requests: (activeRequests as Array<{ status: string }>)
                        .filter(r => r.status === 'received').length,
                    pending_tasks: pendingTasks.slice(0, 10),
                },
            };

            const result = await this.processTask(virtualTask);

            await this.respond(result);
            await this.updateState('idle');
        } catch (err) {
            console.error('[Scheduler] Check failed:', (err as Error).message);
            await audit.log({
                agent_id: this.id,
                event_type: 'error',
                message: `Scheduled check failed: ${(err as Error).message}`,
            });
            await this.updateState('idle');
        }
    }

    start(): void {
        console.log(`[Scheduler] Starting with interval: ${this.intervalMs / 1000}s`);
        this.runScheduledCheck();
        this.intervalHandle = setInterval(() => this.runScheduledCheck(), this.intervalMs);
    }

    stop(): void {
        if (this.intervalHandle) {
            clearInterval(this.intervalHandle);
            this.intervalHandle = null;
            console.log('[Scheduler] Stopped');
        }
    }
}
