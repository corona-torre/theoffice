'use client';

import { useState, useEffect, useRef, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useAgentState } from '@/hooks/useAgentState';
import { useRequestTrace } from '@/hooks/useRequestTrace';
import { useSpeechBubbles } from '@/hooks/useSpeechBubbles';
import { fetchApi, postApi } from '@/lib/api';
import { OfficeScene } from '@/components/office/OfficeScene';

const AGENT_EMOJIS: Record<string, string> = {
    lead: '👨‍💼',
    backend: '⚙️',
    frontend: '🎨',
    qa: '🔍',
    content: '✍️',
    scheduler: '⏰',
    architect: '🏛️',
    dba: '🗄️',
    security: '🔐',
    auditor: '📋',
    devops: '🚀',
};

const EVENT_ICONS: Record<string, string> = {
    done: '✅',
    working: '🟠',
    responding: '💬',
    thinking: '🧠',
    error: '❌',
    delegating: '📤',
    user: '👤',
    heartbeat: '💚',
};

const STATUS_COLORS: Record<string, string> = {
    received: '#6bcbff',
    analyzing: '#ffd93d',
    delegated: '#c084fc',
    working: '#f97316',
    review: '#ff6b6b',
    done: '#00ff88',
    failed: '#ef4444',
    cancelled: '#888888',
    paused: '#ffb400',
};

interface ActivityEntry {
    id: number;
    timestamp: string;
    agent_id: string;
    event_type: string;
    message?: string;
    tokens_input?: number;
    tokens_output?: number;
    cost_usd?: number;
}

interface RequestEntry {
    id: string;
    content: string;
    status: string;
    assigned_to?: string;
    created_at: string;
}

export default function OfficePage() {
    const router = useRouter();
    const { connected, subscribe } = useWebSocket();
    const { agents, onlineCount } = useAgentState();
    const { trace, loading: traceLoading, loadTrace, clearTrace } = useRequestTrace();

    const handleLogout = async () => {
        await fetch('/api/auth/logout', { method: 'POST' });
        router.push('/login');
    };

    const handleReset = async () => {
        if (!window.confirm('⚠️ ¿Borrar TODAS las peticiones, tareas y logs? Esta acción no se puede deshacer.')) return;
        try {
            await postApi('/api/reset', {});
            setActivityLog([]);
            setRequests([]);
            setAllRequests([]);
            setLastResponse(null);
            clearTrace();
        } catch (err) {
            alert('Error al resetear: ' + (err as Error).message);
        }
    };
    const [deployedUrls, setDeployedUrls] = useState<Record<string, string>>({});
    const [deploying, setDeploying] = useState<Record<string, boolean>>({});
    const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
    const [requests, setRequests] = useState<RequestEntry[]>([]);      // active only (pipeline)
    const [allRequests, setAllRequests] = useState<RequestEntry[]>([]); // all recent (trace/responses)
    const [activeTab, setActiveTab] = useState<string>(() => {
        if (typeof window !== 'undefined') return localStorage.getItem('office_active_tab') || 'office';
        return 'office';
    });

    // Modal for full agent response
    const [modal, setModal] = useState<{ title: string; content: string; color: string } | null>(null);
    const [newRequest, setNewRequest] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [stats, setStats] = useState<any>(null);
    const [continuation, setContinuation] = useState<{ slug: string; title: string } | null>(null);
    const [lastResponse, setLastResponse] = useState<{ agent: string; color: string; text: string; time: string } | null>(null);

    // Toast notifications
    const [toasts, setToasts] = useState<Array<{ id: number; message: string; type: 'success' | 'error' | 'info' | 'working' }>>([]);
    const toastId = useRef(0);

    // Completion notification
    const [completedNotif, setCompletedNotif] = useState<{ req: RequestEntry; summary: string } | null>(null);
    const prevRequestIds = useRef<Set<string>>(new Set());

    // Currently active step label (last meaningful activity)
    const [currentStep, setCurrentStep] = useState<{ agent: string; color: string; verb: string; msg: string } | null>(null);

    // Ask mode — conversational AI, no pipeline
    const [askMode, setAskMode] = useState(false);
    const [askChat, setAskChat] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
    const [asking, setAsking] = useState(false);

    // Auto-continuation: most recent done project, shown as passive suggestion in Build mode
    const [autoContinuation, setAutoContinuation] = useState<{ slug: string; title: string } | null>(null);

    const agentIds = agents.map(a => a.agent_id);
    const speechBubbles = useSpeechBubbles(subscribe, agentIds);

    const addToast = (message: string, type: 'success' | 'error' | 'info' | 'working' = 'info', duration = 5000) => {
        const id = ++toastId.current;
        setToasts(prev => [...prev, { id, message, type }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), duration);
    };

    // Extract human-readable text from agent output_data JSON
    const extractResponse = (output: Record<string, unknown> | undefined): string | null => {
        if (!output) return null;
        // Try common response fields in order of preference
        for (const key of ['response', 'content', 'result', 'message', 'answer', 'text', 'analysis']) {
            if (typeof output[key] === 'string' && (output[key] as string).length > 0) {
                return output[key] as string;
            }
        }
        // Fallback: pretty-print the whole object
        return JSON.stringify(output, null, 2);
    };

    const switchTab = (tabId: string) => {
        setActiveTab(tabId);
        localStorage.setItem('office_active_tab', tabId);
    };

    // Close modal on Escape
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setModal(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const openModal = (title: string, content: string, color: string) => {
        setModal({ title, content, color });
    };

    const refreshRequests = () => {
        fetchApi<RequestEntry[]>('/api/requests/active').then(active => {
            setRequests(active);
        }).catch(() => { });
        fetchApi<RequestEntry[]>('/api/requests').then(all => {
            setAllRequests(all);
            // Detect newly completed requests
            all.forEach(req => {
                if (req.status === 'done' && prevRequestIds.current.has(req.id + ':active')) {
                    prevRequestIds.current.delete(req.id + ':active');
                    setCompletedNotif({ req, summary: '' });
                } else if (req.status === 'failed' && prevRequestIds.current.has(req.id + ':active')) {
                    prevRequestIds.current.delete(req.id + ':active');
                    addToast(`❌ Request falló: "${req.content.substring(0, 50)}"`, 'error', 8000);
                }
            });
            // Auto-continuation: use most recent done request as passive suggestion
            const lastDone = [...all].reverse().find(r => r.status === 'done');
            if (lastDone) {
                setAutoContinuation(prev => {
                    // Only update if different (avoid re-render loop)
                    if (prev?.slug === getWorkspaceSlug(lastDone)) return prev;
                    return { slug: getWorkspaceSlug(lastDone), title: lastDone.content.substring(0, 50) };
                });
            }
        }).catch(() => { });
    };

    // Mark a request as "was active" so we can detect completion
    const trackActiveRequest = (id: string) => {
        prevRequestIds.current.add(id + ':active');
    };

    const controlRequest = async (id: string, action: 'cancel' | 'pause' | 'resume') => {
        try {
            await postApi(`/api/requests/${id}/${action}`, {});
            refreshRequests();
        } catch (err) {
            console.error(`Failed to ${action} request:`, err);
        }
    };

    const handleStopAll = async () => {
        if (!window.confirm(`⛔ ¿Detener TODOS los ${requests.length} request(s) activos y abortar agentes en curso?`)) return;
        try {
            const result = await postApi<{ cancelled: number }>('/api/requests/cancel-all', {});
            setRequests([]);
            alert(`✅ ${result.cancelled} request(s) cancelados`);
        } catch (err) {
            alert('Error al cancelar: ' + (err as Error).message);
        }
    };

    useEffect(() => {
        fetchApi<ActivityEntry[]>('/api/activity?limit=200')
            .then(data => setActivityLog(data.reverse()))
            .catch(() => { });
        refreshRequests();
        fetchApi('/api/stats').then(setStats).catch(() => { });
    }, []);

    useEffect(() => {
        const STEP_VERBS: Record<string, string> = {
            thinking:   'pensando',
            working:    'trabajando',
            responding: 'respondiendo',
            delegating: 'delegando',
            done:       'terminó',
            error:      'error',
        };

        const unsub1 = subscribe('audit', (data: any) => {
            if (data?.payload) {
                const entry = data.payload;
                setActivityLog(prev => [...prev.slice(-500), entry]);
                // Update current step with meaningful events only
                if (['thinking', 'working', 'delegating', 'responding'].includes(entry.event_type)) {
                    const agentInfo = agents.find(a => a.agent_id === entry.agent_id);
                    setCurrentStep({
                        agent: agentInfo?.config?.name ?? entry.agent_id,
                        color: agentInfo?.config?.color ?? '#00d4ff',
                        verb: STEP_VERBS[entry.event_type] ?? entry.event_type,
                        msg: entry.message?.substring(0, 90) ?? '',
                    });
                }
            }
        });

        const unsub2 = subscribe('responses', (data: any) => {
            if (data?.payload?.message && data?.payload?.agent_id) {
                const agentId = data.payload.agent_id as string;
                const agentInfo = agents.find(a => a.agent_id === agentId);
                const msg = data.payload.message as string;
                setLastResponse({
                    agent: agentInfo?.config?.name ?? agentId,
                    color: agentInfo?.config?.color ?? '#00d4ff',
                    text: msg,
                    time: new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                });
                // Extract human-readable summary for completion notification
                let summary = '';
                try {
                    const parsed = JSON.parse(msg);
                    summary = parsed.summary || parsed.certificate_reason || parsed.response || parsed.message || '';
                } catch { summary = msg.substring(0, 200); }
                if (agentId === 'auditor' || agentId === 'lead') {
                    setCompletedNotif(prev => prev ? { ...prev, summary } : null);
                }
            }
            refreshRequests();
        });

        const unsub3 = subscribe('agent_state', (data: any) => {
            if (data?.payload?.status === 'idle') {
                // An agent went idle — if no more working agents, clear step after delay
                setTimeout(() => {
                    setCurrentStep(prev => {
                        const agentInfo = agents.find(a => a.agent_id === data?.payload?.agent_id);
                        if (prev?.agent === (agentInfo?.config?.name ?? data?.payload?.agent_id)) return null;
                        return prev;
                    });
                }, 3000);
            }
        });

        return () => { unsub1(); unsub2(); unsub3(); };
    }, [subscribe]);

    useEffect(() => {
        const interval = setInterval(() => {
            fetchApi('/api/stats').then(setStats).catch(() => { });
            refreshRequests();
        }, 10000);
        return () => clearInterval(interval);
    }, []);

    const handleSubmitRequest = async (e: FormEvent) => {
        e.preventDefault();
        if (!newRequest.trim() || submitting || asking) return;

        // Ask mode — conversational, multi-turn
        if (askMode) {
            setAsking(true);
            const q = newRequest.trim();
            setNewRequest('');
            // Add user message immediately
            setAskChat(prev => [...prev, { role: 'user', text: q }]);
            try {
                const activeSug = continuation || autoContinuation;
                const wsSlug = activeSug?.slug;
                // Pass last 10 turns as history
                const history = askChat.slice(-10).map(m => ({ role: m.role, content: m.text }));
                const result = await postApi<{ answer: string }>('/api/ask', { question: q, workspace_slug: wsSlug, history });
                setAskChat(prev => [...prev, { role: 'assistant', text: result.answer }]);
            } catch (err) {
                setAskChat(prev => [...prev, { role: 'assistant', text: '❌ Error: ' + (err as Error).message }]);
            } finally {
                setAsking(false);
            }
            return;
        }

        setSubmitting(true);
        try {
            const body: Record<string, unknown> = { content: newRequest, source: 'dashboard' };
            // Explicit continuation takes priority; fall back to auto-continuation
            const activeContinuation = continuation || autoContinuation;
            if (activeContinuation) body.workspace_slug = activeContinuation.slug;
            const created = await postApi<{ id: string }>('/api/requests', body);
            if (created?.id) trackActiveRequest(created.id);
            const verb = activeContinuation ? `↩ Ajuste enviado a "${activeContinuation.title.substring(0, 30)}"` : '✅ Request enviado';
            addToast(`${verb} — Lead está analizando...`, 'working', 6000);
            setNewRequest('');
            setContinuation(null);
            refreshRequests();
        } catch (err) {
            addToast('❌ Error al enviar el request', 'error');
            console.error('Failed to submit request:', err);
        } finally {
            setSubmitting(false);
        }
    };

    const getWorkspaceSlug = (req: RequestEntry): string => {
        const shortId = req.id.slice(-6);
        const base = req.content.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 40);
        return `${base}-${shortId}`;
    };

    const startContinuation = (req: RequestEntry) => {
        setContinuation({ slug: getWorkspaceSlug(req), title: req.content.slice(0, 50) });
        switchTab('office');
    };

    const deployRequest = async (req: RequestEntry) => {
        const slug = getWorkspaceSlug(req);
        setDeploying(prev => ({ ...prev, [req.id]: true }));
        try {
            const result = await postApi<{ ok: boolean; url: string }>(`/api/requests/${req.id}/deploy`, { workspace_slug: slug });
            setDeployedUrls(prev => ({ ...prev, [req.id]: result.url }));
        } catch (err) {
            alert('Deploy error: ' + (err as Error).message);
        } finally {
            setDeploying(prev => ({ ...prev, [req.id]: false }));
        }
    };

    const totalTokens = stats?.activity?.total_tokens || 0;
    const totalCost = parseFloat(stats?.activity?.total_cost || 0);
    const totalTasks = parseInt(stats?.requests?.total || 0);
    const workingAgents = agents.filter(a => ['working', 'thinking'].includes(a.status));
    const isSystemBusy = requests.length > 0 || workingAgents.length > 0;

    const formatTime = (ts: string) => {
        try {
            return new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        } catch { return ''; }
    };

    const formatNumber = (n: number) => {
        if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
        if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
        return String(n);
    };

    const tabs = [
        { id: 'office', label: '🏢 Main Office' },
        { id: 'responses', label: '💬 Responses' },
        { id: 'stats', label: '📊 Agent Usage' },
        { id: 'tokens', label: '🪙 Token Monitor' },
        { id: 'trace', label: '🔍 Request Trace' },
    ];

    return (
        <>
            <header className="app-header">
                <div className="app-logo">
                    <div className="app-logo-icon">🏢</div>
                    <div>
                        <h1>TheOffice IT</h1>
                        <div className="subtitle">AI Office Dashboard</div>
                    </div>
                    <span className="live-badge">
                        <span className="live-dot" />
                        {connected ? 'LIVE' : 'OFFLINE'}
                    </span>
                </div>
                <div className="header-stats">
                    <div className="header-stat">
                        <span className="label">Tasks:</span>
                        <span className="value">{totalTasks}</span>
                    </div>
                    <div className="header-stat">
                        <span className="label">Tokens:</span>
                        <span className="value">{formatNumber(totalTokens)}</span>
                    </div>
                    <div className="header-stat">
                        <span className="label">Cost:</span>
                        <span className="value">${totalCost.toFixed(4)}</span>
                    </div>
                    {isSystemBusy && (
                        <div className="header-stat" style={{ color: '#f97316' }}>
                            <span className="label">Active:</span>
                            <span className="value" style={{ animation: 'light-flicker 1.5s infinite' }}>
                                {requests.length > 0 ? `${requests.length} req` : ''}{workingAgents.length > 0 ? ` ${workingAgents.length} agents` : ''}
                            </span>
                        </div>
                    )}
                    {isSystemBusy && (
                        <button onClick={handleStopAll} className="stop-all-btn" title="Cancelar todos los requests activos y abortar agentes">
                            ⛔ STOP ALL
                        </button>
                    )}
                    <button onClick={handleReset} className="reset-btn" title="Limpiar todas las peticiones y logs">
                        🗑 RESET
                    </button>
                    <button onClick={handleLogout} className="logout-btn" title="Cerrar sesión">
                        ⏻ EXIT
                    </button>
                </div>
            </header>

            <nav className="nav-tabs">
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        className={`nav-tab ${activeTab === tab.id ? 'active' : ''}`}
                        onClick={() => switchTab(tab.id)}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            {activeTab === 'office' && (
                <div className="main-content">
                    <div className="office-scene-container">
                        <OfficeScene
                            agents={agents}
                            onlineCount={onlineCount}
                            speechBubbles={speechBubbles}
                            totalCost={totalCost}
                            connected={connected}
                        />
                    </div>

                    <div className="side-panel">

                        {/* ── Mission Status HUD ── */}
                        {isSystemBusy && (
                            <div className="mission-hud">
                                <div className="mission-hud-header">
                                    <span className="mission-dot" />
                                    MISIÓN EN CURSO
                                </div>
                                {requests[0] && (
                                    <div className="mission-request-text">
                                        "{requests[0].content.substring(0, 80)}{requests[0].content.length > 80 ? '…' : ''}"
                                    </div>
                                )}
                                {currentStep ? (
                                    <div className="mission-current-agent">
                                        <span className="mission-agent-name" style={{ color: currentStep.color }}>
                                            {currentStep.agent}
                                        </span>
                                        <span className="mission-agent-verb"> está {currentStep.verb}</span>
                                        {currentStep.msg && (
                                            <div className="mission-agent-msg">"{currentStep.msg}"</div>
                                        )}
                                    </div>
                                ) : (
                                    <div className="mission-current-agent">
                                        {workingAgents.length > 0
                                            ? workingAgents.map(a => (
                                                <span key={a.agent_id} className="mission-agent-name" style={{ color: a.config?.color }}>
                                                    {a.config?.name ?? a.agent_id}{' '}
                                                </span>
                                            ))
                                            : <span style={{ color: 'var(--text-muted)' }}>procesando...</span>
                                        }
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="panel-section">
                            <div className="panel-header">
                                🚀 Request Pipeline
                                <span className="badge">{requests.length} active</span>
                            </div>
                            <div className="pipeline-container">
                                {requests.length === 0 ? (
                                    <div className="pipeline-empty">
                                        <div style={{ fontSize: '24px', marginBottom: '8px' }}>💬</div>
                                        Waiting for requests...
                                    </div>
                                ) : (
                                    requests.slice(0, 5).map(req => (
                                        <div key={req.id} className="pipeline-item" style={{ borderColor: STATUS_COLORS[req.status] || '#555' }}>
                                            <div className="content">{req.content}</div>
                                            <div className="meta">
                                                <span style={{ color: STATUS_COLORS[req.status] }}>{req.status}</span>
                                                {req.assigned_to && <span>→ {req.assigned_to}</span>}
                                                <span>{formatTime(req.created_at)}</span>
                                            </div>
                                            {!['done', 'failed', 'cancelled'].includes(req.status) && (
                                                <div className="request-controls">
                                                    <button
                                                        className="ctrl-btn cancel"
                                                        onClick={() => controlRequest(req.id, 'cancel')}
                                                        title="Cancel request"
                                                    >
                                                        🛑 cancel
                                                    </button>
                                                    {req.status !== 'paused' && (
                                                        <button
                                                            className="ctrl-btn pause"
                                                            onClick={() => controlRequest(req.id, 'pause')}
                                                            title="Pause request"
                                                        >
                                                            ⏸ pause
                                                        </button>
                                                    )}
                                                    {req.status === 'paused' && (
                                                        <button
                                                            className="ctrl-btn resume"
                                                            onClick={() => controlRequest(req.id, 'resume')}
                                                            title="Resume request"
                                                        >
                                                            ▶ resume
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    ))
                                )}
                            </div>
                            <div className="status-legend">
                                {Object.entries(STATUS_COLORS).map(([status, color]) => (
                                    <div key={status} className="legend-item">
                                        <div className="legend-dot" style={{ background: color }} />
                                        {status}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Last Response panel */}
                        <div className="last-response-panel">
                            <div className="last-response-header">
                                <span className="last-response-who">
                                    📡 <span style={{ color: lastResponse?.color ?? 'var(--accent-cyan)' }}>
                                        {lastResponse ? lastResponse.agent : 'Last Response'}
                                    </span>
                                    {lastResponse && <span style={{ color: 'var(--text-muted)', fontSize: '6px' }}>{lastResponse.time}</span>}
                                </span>
                                {lastResponse && (
                                    <button
                                        className="last-response-view"
                                        onClick={() => switchTab('responses')}
                                    >
                                        VIEW FULL
                                    </button>
                                )}
                            </div>
                            {lastResponse ? (
                                <div className="last-response-text" style={{ borderColor: lastResponse.color }}>
                                    {lastResponse.text}
                                </div>
                            ) : (
                                <div className="last-response-empty">No responses yet...</div>
                            )}
                        </div>

                        <div className="panel-section" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                            <div className="panel-header">
                                📋 Activity Log <span style={{ fontSize: '10px', color: 'var(--accent-green)' }}>• LIVE</span>
                                <span className="badge">{activityLog.length} events</span>
                            </div>
                            <div className="activity-log-container">
                                {[...activityLog].reverse().slice(0, 100).map((entry, i) => (
                                    <div key={entry.id || i} className="activity-entry">
                                        <span className="activity-time">{formatTime(entry.timestamp)}</span>
                                        <span className={`activity-badge ${entry.event_type}`}>{entry.event_type}</span>
                                        <span className="activity-agent" style={{ color: agents.find(a => a.agent_id === entry.agent_id)?.config?.color || '#888' }}>
                                            {entry.agent_id}
                                        </span>
                                        <span className="activity-icon">{EVENT_ICONS[entry.event_type] || '📌'}</span>
                                        <span className="activity-message">
                                            {entry.message ? `"${entry.message}"` : ''}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Ask chat panel */}
                        {askMode && askChat.length > 0 && (
                            <div className="ask-chat-panel">
                                <div className="ask-chat-header">
                                    <span>💬 Chat</span>
                                    <button className="ask-close" onClick={() => setAskChat([])}>🗑</button>
                                </div>
                                <div className="ask-chat-messages">
                                    {askChat.map((m, i) => (
                                        <div key={i} className={`ask-msg ask-msg-${m.role}`}>
                                            {m.role === 'user'
                                                ? <span className="ask-msg-you">Vos:</span>
                                                : <span className="ask-msg-ai">🤖</span>
                                            }
                                            <span className="ask-msg-text">{m.text}</span>
                                        </div>
                                    ))}
                                    {asking && <div className="ask-msg ask-msg-assistant"><span className="ask-msg-ai">🤖</span><span className="thinking-dots"><span>.</span><span>.</span><span>.</span></span></div>}
                                </div>
                            </div>
                        )}

                        <form className="new-request-form" onSubmit={handleSubmitRequest}>
                            {continuation && (
                                <div className="continuation-banner">
                                    <span>↩ Continuando: <strong>{continuation.title}</strong></span>
                                    <button type="button" onClick={() => setContinuation(null)}>✕</button>
                                </div>
                            )}
                            {!askMode && !continuation && autoContinuation && (
                                <div className="auto-continuation-banner">
                                    <span>📎 Ajuste a: <strong>{autoContinuation.title}</strong></span>
                                    <button type="button" onClick={() => setAutoContinuation(null)} title="Iniciar nuevo proyecto">✕ nuevo</button>
                                </div>
                            )}
                            <div className="ask-mode-toggle">
                                <button
                                    type="button"
                                    className={`ask-toggle-btn ${!askMode ? 'active' : ''}`}
                                    onClick={() => setAskMode(false)}
                                    title="Build: envía una tarea al equipo de agentes"
                                >🔨 Build</button>
                                <button
                                    type="button"
                                    className={`ask-toggle-btn ${askMode ? 'active' : ''}`}
                                    onClick={() => setAskMode(true)}
                                    title="Ask: chat libre — cualquier pregunta"
                                >💬 Ask</button>
                            </div>
                            <div className="new-request-row">
                                <input
                                    type="text"
                                    placeholder={
                                        askMode
                                            ? 'Preguntá cualquier cosa — comandos, URLs, conceptos...'
                                            : autoContinuation && !continuation
                                                ? `Ajuste al proyecto — p.ej. "exponer en puerto 3029"...`
                                                : continuation ? 'Qué querés agregar o cambiar...' : 'Describí el proyecto a construir...'
                                    }
                                    value={newRequest}
                                    onChange={e => setNewRequest(e.target.value)}
                                    disabled={submitting || asking}
                                />
                                <button
                                    type="submit"
                                    disabled={!newRequest.trim() || submitting || asking}
                                    style={askMode ? { background: 'rgba(192,132,252,0.15)', borderColor: 'rgba(192,132,252,0.5)', color: '#c084fc' } : {}}
                                >
                                    {asking ? '⏳' : askMode ? 'Ask' : submitting ? '...' : 'Send'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {activeTab === 'stats' && (
                <div className="stats-grid">
                    {agents.map(agent => (
                        <div key={agent.agent_id} className="stat-card">
                            <div className="label" style={{ color: agent.config?.color }}>
                                {AGENT_EMOJIS[agent.agent_id]} {agent.config?.name || agent.agent_id}
                            </div>
                            <div className="value">{agent.tasks_completed}</div>
                            <div className="detail">
                                Tasks completed • {agent.config?.model?.split('-').slice(0, 2).join('-') || 'N/A'}
                            </div>
                            <div className="detail" style={{ marginTop: 4 }}>
                                Status: <span style={{ color: agent.status === 'working' ? 'var(--accent-orange)' : 'var(--accent-green)' }}>{agent.status}</span>
                                {' • '}Tokens: {formatNumber(agent.total_tokens)} • Cost: ${parseFloat(String(agent.total_cost)).toFixed(4)}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {activeTab === 'tokens' && (
                <div className="stats-grid">
                    <div className="stat-card">
                        <div className="label">Total Tokens</div>
                        <div className="value">{formatNumber(totalTokens)}</div>
                        <div className="detail">Across all agents</div>
                    </div>
                    <div className="stat-card">
                        <div className="label">Total Cost</div>
                        <div className="value">${totalCost.toFixed(4)}</div>
                        <div className="detail">USD spent on API calls</div>
                    </div>
                    <div className="stat-card">
                        <div className="label">Active Requests</div>
                        <div className="value">{requests.length}</div>
                        <div className="detail">Currently being processed</div>
                    </div>
                    <div className="stat-card">
                        <div className="label">Total Events</div>
                        <div className="value">{formatNumber(activityLog.length)}</div>
                        <div className="detail">Activity log entries</div>
                    </div>
                    <div className="stat-card">
                        <div className="label">Agents Online</div>
                        <div className="value">{onlineCount}/{agents.length}</div>
                        <div className="detail">Ready to work</div>
                    </div>
                </div>
            )}

            {activeTab === 'responses' && (
                <div className="responses-layout">
                    {/* Sidebar: lista de requests */}
                    <div className="trace-sidebar">
                        <div className="panel-header" style={{ marginBottom: 12 }}>
                            💬 Conversations
                            <span className="badge">{allRequests.length}</span>
                        </div>
                        <div className="trace-request-list">
                            {allRequests.length === 0 && (
                                <div className="pipeline-empty">Sin requests todavía</div>
                            )}
                            {[...allRequests].reverse().map(req => (
                                <button
                                    key={req.id}
                                    className={`trace-request-item ${trace?.request.id === req.id ? 'active' : ''}`}
                                    onClick={() => trace?.request.id === req.id ? clearTrace() : loadTrace(req.id)}
                                >
                                    <div className="trace-req-content">{req.content.substring(0, 60)}{req.content.length > 60 ? '…' : ''}</div>
                                    <div className="trace-req-meta">
                                        <span style={{ color: STATUS_COLORS[req.status] || '#888' }}>{req.status}</span>
                                        <span>{formatTime(req.created_at)}</span>
                                    </div>
                                    {req.status === 'done' && (
                                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                            <button
                                                className="ctrl-btn continue"
                                                style={{ width: '100%' }}
                                                onClick={e => { e.stopPropagation(); startContinuation(req); }}
                                            >
                                                ↩ Continuar proyecto
                                            </button>
                                            {deployedUrls[req.id] ? (
                                                <a
                                                    className="ctrl-btn resume"
                                                    style={{ width: '100%', textAlign: 'center', textDecoration: 'none', display: 'block' }}
                                                    href={deployedUrls[req.id]}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    onClick={e => e.stopPropagation()}
                                                >
                                                    🌐 {deployedUrls[req.id]}
                                                </a>
                                            ) : (
                                                <button
                                                    className="ctrl-btn"
                                                    style={{ width: '100%', background: 'rgba(0,212,255,0.12)', borderColor: 'var(--accent-cyan)', color: 'var(--accent-cyan)' }}
                                                    disabled={deploying[req.id]}
                                                    onClick={e => { e.stopPropagation(); deployRequest(req); }}
                                                >
                                                    {deploying[req.id] ? '⏳ Building...' : '🚀 Deploy & Open'}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Detalle: conversación */}
                    <div className="responses-detail">
                        {!trace && !traceLoading && (
                            <div className="trace-empty">
                                <div style={{ fontSize: 32, marginBottom: 12 }}>💬</div>
                                <div>Seleccioná un request para ver las respuestas</div>
                            </div>
                        )}
                        {traceLoading && (
                            <div className="trace-empty">⏳ Cargando...</div>
                        )}
                        {trace && !traceLoading && (
                            <div className="conversation-thread">
                                {/* Pregunta del usuario */}
                                <div className="conv-message user-message">
                                    <div className="conv-meta">
                                        <span className="conv-who">👤 You</span>
                                        <span className="conv-time">{formatTime(trace.request.created_at)}</span>
                                        <span className="conv-source">{trace.request.source}</span>
                                    </div>
                                    <div className="conv-bubble user-bubble">
                                        {trace.request.content}
                                    </div>
                                </div>

                                {/* Respuestas de cada agente (solo tasks con output) */}
                                {trace.tasks
                                    .filter(t => t.output_data)
                                    .map(task => {
                                        const color = task.agent_config?.color || '#888';
                                        const response = extractResponse(task.output_data);
                                        const taskTokens = task.activity.reduce((s, a) => s + (a.tokens_input || 0) + (a.tokens_output || 0), 0);
                                        const agentLabel = `${AGENT_EMOJIS[task.agent_id] || '🤖'} ${task.agent_config?.name || task.agent_id}`;
                                        const isLong = response && response.length > 300;
                                        const preview = isLong ? response!.substring(0, 300) + '…' : response;
                                        return (
                                            <div key={task.id} className="conv-message agent-message">
                                                <div className="conv-meta">
                                                    <span className="conv-who" style={{ color }}>
                                                        {agentLabel}
                                                    </span>
                                                    <span className={`trace-badge-status ${task.status}`}>{task.status}</span>
                                                    <span className="conv-type">{task.type}</span>
                                                    {task.duration_ms && (
                                                        <span className="conv-time">
                                                            {task.duration_ms < 1000 ? `${task.duration_ms}ms` : `${(task.duration_ms / 1000).toFixed(1)}s`}
                                                        </span>
                                                    )}
                                                    {taskTokens > 0 && (
                                                        <span className="conv-tokens">{formatNumber(taskTokens)} tok</span>
                                                    )}
                                                    {isLong && (
                                                        <button
                                                            className="expand-response-btn"
                                                            onClick={() => openModal(agentLabel, response!, color)}
                                                            title="Ver respuesta completa"
                                                        >
                                                            ⤢ EXPAND
                                                        </button>
                                                    )}
                                                </div>
                                                <div
                                                    className={`conv-bubble agent-bubble ${isLong ? 'clickable-bubble' : ''}`}
                                                    style={{ borderColor: `${color}44` }}
                                                    onClick={isLong ? () => openModal(agentLabel, response!, color) : undefined}
                                                    title={isLong ? 'Click para ver respuesta completa' : undefined}
                                                >
                                                    <pre className="conv-response">{preview}</pre>
                                                </div>
                                            </div>
                                        );
                                    })
                                }

                                {trace.request.status === 'analyzing' || trace.request.status === 'working' ? (
                                    <div className="conv-thinking">
                                        <span className="thinking-dots"><span>.</span><span>.</span><span>.</span></span>
                                        Procesando...
                                    </div>
                                ) : null}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {activeTab === 'trace' && (
                <div className="trace-layout">
                    {/* Lista de requests */}
                    <div className="trace-sidebar">
                        <div className="panel-header" style={{ marginBottom: 12 }}>
                            🗂 Requests
                            <span className="badge">{allRequests.length}</span>
                        </div>
                        <div className="trace-request-list">
                            {allRequests.length === 0 && (
                                <div className="pipeline-empty">Sin requests todavía</div>
                            )}
                            {[...allRequests].reverse().map(req => (
                                <button
                                    key={req.id}
                                    className={`trace-request-item ${trace?.request.id === req.id ? 'active' : ''}`}
                                    onClick={() => trace?.request.id === req.id ? clearTrace() : loadTrace(req.id)}
                                >
                                    <div className="trace-req-content">{req.content.substring(0, 60)}{req.content.length > 60 ? '…' : ''}</div>
                                    <div className="trace-req-meta">
                                        <span style={{ color: STATUS_COLORS[req.status] || '#888' }}>{req.status}</span>
                                        <span>{formatTime(req.created_at)}</span>
                                    </div>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Detalle del trace */}
                    <div className="trace-detail">
                        {!trace && !traceLoading && (
                            <div className="trace-empty">
                                <div style={{ fontSize: 32, marginBottom: 12 }}>🔍</div>
                                <div>Seleccioná un request para ver su trace completo</div>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                                    Cada step muestra qué agente actuó, qué tokens consumió y cuánto costó
                                </div>
                            </div>
                        )}
                        {traceLoading && (
                            <div className="trace-empty">
                                <div style={{ fontSize: 24, marginBottom: 8 }}>⏳</div>
                                Cargando trace...
                            </div>
                        )}
                        {trace && !traceLoading && (
                            <>
                                {/* Header del request */}
                                <div className="trace-request-header">
                                    <div className="trace-request-text">"{trace.request.content}"</div>
                                    <div className="trace-request-summary">
                                        <span>📋 {trace.summary?.total_tasks || 0} tasks</span>
                                        <span>🔤 {formatNumber(Number(trace.summary?.total_tokens || 0))} tokens</span>
                                        <span>💰 ${Number(trace.summary?.total_cost || 0).toFixed(4)}</span>
                                        <span style={{ color: STATUS_COLORS[trace.request.status] || '#888' }}>
                                            {trace.request.status}
                                        </span>
                                    </div>
                                </div>

                                {/* Árbol de tasks */}
                                <div className="trace-tree">
                                    {trace.tasks.map(task => {
                                        const taskTokens = task.activity.reduce(
                                            (s, a) => s + (a.tokens_input || 0) + (a.tokens_output || 0), 0
                                        );
                                        const taskCost = task.activity.reduce(
                                            (s, a) => s + Number(a.cost_usd || 0), 0
                                        );
                                        const isChild = !!task.parent_task_id;
                                        return (
                                            <div key={task.id} className={`trace-task ${isChild ? 'child' : 'root'}`}>
                                                <div className="trace-task-header">
                                                    <div className="trace-task-agent" style={{ color: task.agent_config?.color || '#888' }}>
                                                        {AGENT_EMOJIS[task.agent_id] || '🤖'} {task.agent_config?.name || task.agent_id}
                                                    </div>
                                                    <div className="trace-task-badges">
                                                        <span className="trace-badge-type">{task.type}</span>
                                                        <span className={`trace-badge-status ${task.status}`}>{task.status}</span>
                                                        {task.duration_ms && (
                                                            <span className="trace-badge-duration">
                                                                {task.duration_ms < 1000
                                                                    ? `${task.duration_ms}ms`
                                                                    : `${(task.duration_ms / 1000).toFixed(1)}s`}
                                                            </span>
                                                        )}
                                                        {taskTokens > 0 && (
                                                            <span className="trace-badge-tokens">
                                                                {formatNumber(taskTokens)} tok · ${taskCost.toFixed(4)}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="trace-task-desc">
                                                    {task.description.substring(0, 200)}
                                                    {task.description.length > 200 && (
                                                        <button
                                                            className="expand-response-btn"
                                                            onClick={() => openModal(
                                                                `${AGENT_EMOJIS[task.agent_id] || '🤖'} ${task.agent_config?.name || task.agent_id} — Task`,
                                                                task.description,
                                                                task.agent_config?.color || '#888'
                                                            )}
                                                        >⤢ more</button>
                                                    )}
                                                </div>

                                                {/* Task output expandable */}
                                                {task.output_data && (() => {
                                                    const out = extractResponse(task.output_data);
                                                    if (!out) return null;
                                                    const agentLabel = `${AGENT_EMOJIS[task.agent_id] || '🤖'} ${task.agent_config?.name || task.agent_id} — Output`;
                                                    const color = task.agent_config?.color || '#888';
                                                    return (
                                                        <div
                                                            className="trace-task-output clickable-bubble"
                                                            style={{ borderColor: `${color}33` }}
                                                            onClick={() => openModal(agentLabel, out, color)}
                                                            title="Click para ver output completo"
                                                        >
                                                            <span className="trace-output-label" style={{ color }}>output</span>
                                                            <span className="trace-output-preview">{out.substring(0, 120)}{out.length > 120 ? '…' : ''}</span>
                                                            <span className="expand-hint">⤢</span>
                                                        </div>
                                                    );
                                                })()}

                                                {/* Delegaciones salientes */}
                                                {task.messages.filter(m => m.message_type === 'delegate').map(msg => (
                                                    <div key={msg.id} className="trace-delegation">
                                                        <span className="trace-delegation-arrow">└─►</span>
                                                        <span className="trace-delegation-label">
                                                            delegó a <strong style={{ color: agents.find(a => a.agent_id === msg.to_agent)?.config?.color || '#888' }}>
                                                                {msg.to_agent}
                                                            </strong>
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Timeline global */}
                                <div className="panel-header" style={{ marginTop: 20, marginBottom: 8 }}>
                                    📋 Timeline completo
                                </div>
                                <div className="trace-timeline">
                                    {trace.timeline.map((entry, i) => (
                                        <div key={entry.id || i} className="trace-timeline-entry">
                                            <span className="trace-time">{formatTime(entry.timestamp)}</span>
                                            <span className={`activity-badge ${entry.event_type}`}>{entry.event_type}</span>
                                            <span className="trace-agent" style={{ color: agents.find(a => a.agent_id === entry.agent_id)?.config?.color || '#888' }}>
                                                {entry.agent_id}
                                            </span>
                                            {(entry.tokens_input + entry.tokens_output) > 0 && (
                                                <span className="trace-tokens-inline">
                                                    {formatNumber(entry.tokens_input + entry.tokens_output)}t
                                                </span>
                                            )}
                                            <span className="activity-message">{entry.message?.substring(0, 120)}</span>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* ── Full Response Modal ── */}
            {modal && (
                <div className="modal-backdrop" onClick={() => setModal(null)}>
                    <div className="modal-panel" onClick={e => e.stopPropagation()}>
                        <div className="modal-header" style={{ borderColor: `${modal.color}55` }}>
                            <span className="modal-title" style={{ color: modal.color }}>{modal.title}</span>
                            <button className="modal-close" onClick={() => setModal(null)}>✕</button>
                        </div>
                        <div className="modal-body">
                            <pre className="modal-content">{modal.content}</pre>
                        </div>
                        <div className="modal-footer">
                            <button
                                className="modal-copy-btn"
                                onClick={() => navigator.clipboard.writeText(modal.content)}
                            >
                                📋 Copy
                            </button>
                            <span className="modal-char-count">{modal.content.length.toLocaleString()} chars</span>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Completion notification modal ── */}
            {completedNotif && (
                <div className="completion-overlay" onClick={() => setCompletedNotif(null)}>
                    <div className="completion-modal" onClick={e => e.stopPropagation()}>
                        <div className="completion-badge">✅ MISIÓN COMPLETADA</div>
                        <div className="completion-request">
                            "{completedNotif.req.content.substring(0, 100)}{completedNotif.req.content.length > 100 ? '…' : ''}"
                        </div>
                        {completedNotif.summary && (
                            <div className="completion-summary">{completedNotif.summary.substring(0, 300)}</div>
                        )}
                        <div className="completion-actions">
                            <button
                                className="completion-btn primary"
                                onClick={() => { setCompletedNotif(null); switchTab('responses'); loadTrace(completedNotif.req.id); }}
                            >
                                💬 Ver Respuestas
                            </button>
                            <button
                                className="completion-btn secondary"
                                onClick={() => { setCompletedNotif(null); startContinuation(completedNotif.req); }}
                            >
                                ↩ Continuar Proyecto
                            </button>
                            <button
                                className="completion-btn deploy"
                                onClick={() => { setCompletedNotif(null); deployRequest(completedNotif.req); switchTab('responses'); }}
                            >
                                🚀 Deploy
                            </button>
                            <button className="completion-btn close" onClick={() => setCompletedNotif(null)}>
                                ✕ Cerrar
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Toast notifications ── */}
            <div className="toast-container">
                {toasts.map(t => (
                    <div key={t.id} className={`toast toast-${t.type}`}>
                        {t.message}
                    </div>
                ))}
            </div>
        </>
    );
}
