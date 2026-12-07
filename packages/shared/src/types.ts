export type AgentId = 'lead' | 'backend' | 'frontend' | 'qa' | 'content' | 'scheduler';

export type RequestStatus = 'received' | 'analyzing' | 'delegated' | 'working' | 'review' | 'done' | 'failed';

export type TaskStatus = 'pending' | 'assigned' | 'working' | 'done' | 'failed' | 'escalated';

export type TaskType = 'code' | 'review' | 'test' | 'content' | 'analyze' | 'schedule';

export type AgentStatus = 'idle' | 'working' | 'thinking' | 'error' | 'offline';

export type EventType = 'thinking' | 'responding' | 'delegating' | 'done' | 'error' | 'heartbeat' | 'working' | 'user';

export type MessageType = 'delegate' | 'response' | 'escalate' | 'question' | 'notify' | 'approve' | 'reject';

export interface Request {
    id: string;
    source: string;
    channel_id?: string;
    user_id?: string;
    content: string;
    status: RequestStatus;
    priority: number;
    assigned_to?: AgentId;
    created_at: Date;
    updated_at: Date;
}

export interface Task {
    id: string;
    request_id: string;
    agent_id: AgentId;
    type: TaskType;
    description: string;
    status: TaskStatus;
    input_data?: Record<string, unknown>;
    output_data?: Record<string, unknown>;
    parent_task_id?: string;
    created_at: Date;
    completed_at?: Date;
}

export interface ActivityLogEntry {
    id: number;
    timestamp: Date;
    agent_id: AgentId;
    event_type: EventType;
    request_id?: string;
    task_id?: string;
    message?: string;
    metadata?: Record<string, unknown>;
    tokens_input: number;
    tokens_output: number;
    cost_usd: number;
}

export interface AgentState {
    agent_id: AgentId;
    status: AgentStatus;
    current_task_id?: string;
    last_heartbeat: Date;
    total_tokens: number;
    total_cost: number;
    tasks_completed: number;
    metadata?: Record<string, unknown>;
}

export interface AgentMessage {
    id: number;
    timestamp: Date;
    from_agent: AgentId;
    to_agent: AgentId;
    message_type: MessageType;
    content: string;
    task_id?: string;
    request_id?: string;
    metadata?: Record<string, unknown>;
}

export interface AgentConfig {
    name: string;
    role: string;
    model: string;
    fallback_model: string;
    avatar: string;
    color: string;
    position: { x: number; y: number };
    system_prompt: string;
    can_delegate_to: AgentId[];
    max_tokens_per_task: number;
}

export interface CostConfig {
    input: number;
    output: number;
}

export interface AppConfig {
    agents: Record<AgentId, AgentConfig>;
    cost_per_million_tokens: Record<string, CostConfig>;
    scheduler_interval_minutes: number;
}

export interface BusMessage {
    id: string;
    type: string;
    payload: Record<string, unknown>;
    timestamp: number;
    source: AgentId | 'system' | 'discord';
}

export interface WebSocketEvent {
    type: 'agent_state' | 'activity_log' | 'request_update' | 'task_update' | 'agent_message' | 'stats';
    data: unknown;
}
