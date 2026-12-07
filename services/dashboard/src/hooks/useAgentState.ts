'use client';
import { useState, useEffect, useCallback } from 'react';
import { fetchApi } from '@/lib/api';

interface AgentData {
    agent_id: string;
    status: string;
    current_task_id: string | null;
    last_heartbeat: string;
    total_tokens: number;
    total_cost: number;
    tasks_completed: number;
    config?: {
        name: string;
        role: string;
        model: string;
        avatar: string;
        color: string;
        position: { x: number; y: number };
        can_delegate_to: string[];
    };
}

export function useAgentState() {
    const [agents, setAgents] = useState<AgentData[]>([]);
    const [loading, setLoading] = useState(true);

    const refresh = useCallback(async () => {
        try {
            const data = await fetchApi<AgentData[]>('/api/agents');
            setAgents(data);
        } catch (err) {
            console.error('[useAgentState]', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
        const interval = setInterval(refresh, 5000);
        return () => clearInterval(interval);
    }, [refresh]);

    const updateAgent = useCallback((agentId: string, updates: Partial<AgentData>) => {
        setAgents(prev => prev.map(a => a.agent_id === agentId ? { ...a, ...updates } : a));
    }, []);

    const onlineCount = agents.filter(a => a.status !== 'offline').length;

    return { agents, loading, refresh, updateAgent, onlineCount };
}
