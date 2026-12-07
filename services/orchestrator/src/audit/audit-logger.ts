import { ActivityLogRepo, AgentStateRepo } from '../db/repositories';
import { getBus } from '../bus/redis-bus';

export class AuditLogger {
    async log(data: {
        agent_id: string;
        event_type: string;
        request_id?: string;
        task_id?: string;
        message?: string;
        metadata?: Record<string, unknown>;
        tokens_input?: number;
        tokens_output?: number;
        cost_usd?: number;
    }): Promise<void> {
        const entry = await ActivityLogRepo.insert(data);

        if (data.tokens_input || data.tokens_output) {
            const totalTokens = (data.tokens_input || 0) + (data.tokens_output || 0);
            await AgentStateRepo.incrementStats(
                data.agent_id,
                totalTokens,
                data.cost_usd || 0,
                data.event_type === 'done'
            );
        }

        const bus = getBus();
        await bus.publish('audit', {
            id: String(entry.id),
            type: 'activity_log',
            payload: entry,
            source: data.agent_id,
        });
    }
}

let instance: AuditLogger | null = null;

export function getAuditLogger(): AuditLogger {
    if (!instance) instance = new AuditLogger();
    return instance;
}
