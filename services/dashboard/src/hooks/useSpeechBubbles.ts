'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { pickBanterPhrase, getIdleChatter } from '@/lib/agentBanter';

const BUBBLE_DURATION_MS = 5500;
const IDLE_MIN_MS = 18_000;
const IDLE_MAX_MS = 35_000;

// Priority: higher number = replaces existing bubble
const EVENT_PRIORITY: Record<string, number> = {
    thinking: 1,
    working: 2,
    responding: 2,
    delegating: 2,
    done: 3,
    error: 3,
};

interface BubbleState {
    text: string;
    key: number;   // increment to force CSS animation restart
    priority: number;
}

type SubscribeFn = (channel: string, handler: (data: unknown) => void) => () => void;

export function useSpeechBubbles(
    subscribe: SubscribeFn,
    availableAgentIds: string[],
): Record<string, BubbleState> {
    const [bubbles, setBubbles] = useState<Record<string, BubbleState>>({});
    const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
    const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeAgents = useRef<Set<string>>(new Set());
    const keyCounter = useRef(0);
    // Track last task context per agent (for topic-aware phrases)
    const agentContext = useRef<Record<string, string>>({});

    const showBubble = useCallback((agentId: string, text: string, priority: number) => {
        setBubbles(prev => {
            const existing = prev[agentId];
            // Don't replace a higher-priority bubble with a lower one
            if (existing && existing.priority > priority) return prev;
            return {
                ...prev,
                [agentId]: { text, key: ++keyCounter.current, priority },
            };
        });

        // Clear previous timer for this agent
        const prev = timers.current.get(agentId);
        if (prev) clearTimeout(prev);

        const t = setTimeout(() => {
            setBubbles(p => {
                const next = { ...p };
                delete next[agentId];
                return next;
            });
            timers.current.delete(agentId);
        }, BUBBLE_DURATION_MS);
        timers.current.set(agentId, t);
    }, []);

    const scheduleIdle = useCallback(() => {
        if (idleTimer.current) clearTimeout(idleTimer.current);
        const delay = IDLE_MIN_MS + Math.random() * (IDLE_MAX_MS - IDLE_MIN_MS);
        idleTimer.current = setTimeout(() => {
            if (activeAgents.current.size === 0) {
                const chatter = getIdleChatter(availableAgentIds);
                chatter.forEach(({ agent, text }, i) => {
                    setTimeout(() => showBubble(agent, text, 0), i * 2500);
                });
            }
            scheduleIdle();
        }, delay);
    }, [availableAgentIds, showBubble]);

    useEffect(() => {
        const unsub = subscribe('audit', (data: unknown) => {
            const entry = (data as any)?.payload;
            if (!entry?.agent_id) return;

            const { agent_id, event_type, message } = entry as {
                agent_id: string;
                event_type: string;
                message?: string;
            };

            // Skip non-visual events
            if (event_type === 'heartbeat' || event_type === 'user') return;

            // Track active/idle agents
            if (event_type === 'thinking' || event_type === 'working' || event_type === 'responding') {
                activeAgents.current.add(agent_id);
            } else if (event_type === 'done' || event_type === 'error') {
                activeAgents.current.delete(agent_id);
            }

            // Store context (task description from 'thinking' messages)
            if (event_type === 'thinking' && message) {
                agentContext.current[agent_id] = message.slice(0, 300);
            }

            const phrase = pickBanterPhrase(
                agent_id,
                event_type,
                agentContext.current[agent_id],
            );
            const priority = EVENT_PRIORITY[event_type] ?? 1;
            showBubble(agent_id, phrase, priority);
        });

        scheduleIdle();

        return () => {
            unsub();
            if (idleTimer.current) clearTimeout(idleTimer.current);
            timers.current.forEach(t => clearTimeout(t));
        };
    }, [subscribe, showBubble, scheduleIdle]);

    return bubbles;
}
