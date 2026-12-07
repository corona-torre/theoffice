'use client';
import { useEffect, useRef, useState, useCallback } from 'react';

export function useWebSocket() {
    const wsRef = useRef<WebSocket | null>(null);
    const [connected, setConnected] = useState(false);
    const [lastEvent, setLastEvent] = useState<unknown>(null);
    const listenersRef = useRef<Map<string, Set<(data: unknown) => void>>>(new Map());

    const subscribe = useCallback((type: string, handler: (data: unknown) => void) => {
        if (!listenersRef.current.has(type)) {
            listenersRef.current.set(type, new Set());
        }
        listenersRef.current.get(type)!.add(handler);
        return () => {
            listenersRef.current.get(type)?.delete(handler);
        };
    }, []);

    useEffect(() => {
        // URL relativa: usa el mismo host que el dashboard (pasa por Traefik)
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}/ws`;

        function connect() {
            const ws = new WebSocket(wsUrl);
            wsRef.current = ws;

            ws.onopen = () => {
                setConnected(true);
                console.log('[WS] Connected to', wsUrl);
            };

            ws.onmessage = (event) => {
                try {
                    const parsed = JSON.parse(event.data as string);
                    setLastEvent(parsed);
                    const handlers = listenersRef.current.get(parsed.type);
                    if (handlers) handlers.forEach(h => h(parsed.data));
                    const allHandlers = listenersRef.current.get('*');
                    if (allHandlers) allHandlers.forEach(h => h(parsed));
                } catch { /* mensaje inválido, ignorar */ }
            };

            ws.onclose = () => {
                setConnected(false);
                setTimeout(connect, 3000);
            };

            ws.onerror = () => ws.close();
        }

        connect();
        return () => { wsRef.current?.close(); };
    }, []);

    return { connected, lastEvent, subscribe };
}
