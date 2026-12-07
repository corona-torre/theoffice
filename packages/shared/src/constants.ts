export const REDIS_CHANNELS = {
    REQUESTS: 'requests',
    TASKS: 'tasks',
    RESPONSES: 'responses',
    AUDIT: 'audit',
    AGENT_STATE: 'agent_state',
    AGENT_MESSAGES: 'agent_messages',
} as const;

export const AGENT_IDS = ['lead', 'backend', 'frontend', 'qa', 'content', 'scheduler'] as const;

export const MODEL_COSTS: Record<string, { input: number; output: number }> = {
    'claude-sonnet-4-20250514': { input: 3.0, output: 15.0 },
    'claude-opus-4-20250514': { input: 15.0, output: 75.0 },
    'deepseek-chat': { input: 0.14, output: 0.28 },
};

export const STATUS_COLORS: Record<string, string> = {
    received: '#6bcbff',
    analyzing: '#ffd93d',
    delegated: '#c084fc',
    working: '#f97316',
    review: '#ff6b6b',
    done: '#00ff88',
    failed: '#ef4444',
};

export const HEARTBEAT_INTERVAL_MS = 30000;
export const SCHEDULER_DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
export const MAX_RETRY_ATTEMPTS = 3;
export const TASK_TIMEOUT_MS = 5 * 60 * 1000;
