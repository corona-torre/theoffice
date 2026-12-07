'use client';
import { useState, useCallback } from 'react';
import { fetchApi } from '@/lib/api';

export interface TraceTask {
    id: string;
    agent_id: string;
    type: string;
    description: string;
    status: string;
    created_at: string;
    completed_at?: string;
    parent_task_id?: string;
    duration_ms?: number;
    output_data?: Record<string, unknown>;
    agent_config?: { name: string; color: string; role: string };
    activity: Array<{
        id: number;
        event_type: string;
        message?: string;
        tokens_input: number;
        tokens_output: number;
        cost_usd: number;
        timestamp: string;
    }>;
    messages: Array<{
        id: number;
        from_agent: string;
        to_agent: string;
        message_type: string;
        content: string;
        timestamp: string;
    }>;
}

export interface TraceData {
    request: {
        id: string;
        content: string;
        status: string;
        source: string;
        created_at: string;
    };
    tasks: TraceTask[];
    timeline: Array<{
        id: number;
        agent_id: string;
        event_type: string;
        message?: string;
        tokens_input: number;
        tokens_output: number;
        cost_usd: number;
        timestamp: string;
    }>;
    summary: {
        total_tasks: number;
        total_tokens: number;
        total_cost: number;
    };
}

export function useRequestTrace() {
    const [trace, setTrace] = useState<TraceData | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const loadTrace = useCallback(async (requestId: string) => {
        setLoading(true);
        setError(null);
        try {
            const data = await fetchApi<TraceData>(`/api/requests/${requestId}/trace`);
            setTrace(data);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setLoading(false);
        }
    }, []);

    const clearTrace = useCallback(() => {
        setTrace(null);
        setError(null);
    }, []);

    return { trace, loading, error, loadTrace, clearTrace };
}
