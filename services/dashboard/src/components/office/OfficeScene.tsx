'use client';

import React from 'react';
import { AgentSprite } from './AgentSprite';

// ─── Interfaces ───────────────────────────────────────────────────────────────
interface AgentState {
    agent_id: string;
    status: string;
    config?: { name?: string; role?: string; color?: string; };
}

interface BubbleState {
    text: string;
    key: number;
    priority: number;
}

export interface OfficeSceneProps {
    agents: AgentState[];
    onlineCount: number;
    speechBubbles: Record<string, BubbleState>;
    totalCost: number;
    connected: boolean;
}

// ─── Virtual canvas ───────────────────────────────────────────────────────────
const SW = 1100;
const SH = 480;

// ─── Room layout:
//   Lead Office    : x:0-215,    y:0-230
//   Ops / Planning : x:0-215,    y:230-480
//   Engineering Hub: x:215-640,  y:0-295   (2×2 grid)
//   QA Lab         : x:215-640,  y:295-480
//   Break Lounge   : x:640-820,  y:0-295
//   Data Center    : x:640-820,  y:295-480
//   Security Ops   : x:820-960,  y:0-240   ← NEW
//   Compliance     : x:960-1100, y:0-240   ← NEW
//   DevOps / Infra : x:820-1100, y:240-480 ← NEW

const AGENT_SLOTS: Record<string, { x: number; y: number }> = {
    lead:      { x: 107, y: 48  },  // Lead Office
    scheduler: { x: 107, y: 280 },  // Ops / Planning
    backend:   { x: 320, y: 38  },  // Engineering Hub — row 1 left
    frontend:  { x: 520, y: 38  },  // Engineering Hub — row 1 right
    architect: { x: 320, y: 163 },  // Engineering Hub — row 2 left
    dba:       { x: 520, y: 163 },  // Engineering Hub — row 2 right
    qa:        { x: 425, y: 308 },  // QA Lab
    security:  { x: 875, y: 42  },  // Security Ops   ← NEW
    auditor:   { x: 1018, y: 42 },  // Compliance     ← NEW
    devops:    { x: 950, y: 320 },  // DevOps / Infra ← NEW
};

// ─── SVG decoration helpers ───────────────────────────────────────────────────

function Plant({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
    return (
        <g transform={`translate(${x},${y}) scale(${s})`}>
            <rect x="-7" y="2" width="14" height="11" rx="1" fill="#150f08" />
            <ellipse cx="0" cy="-4" rx="10" ry="8" fill="#152808" />
            <ellipse cx="-7" cy="0" rx="7" ry="5" fill="#1a3010" />
            <ellipse cx="7" cy="-1" rx="8" ry="6" fill="#122008" />
            <ellipse cx="0" cy="-12" rx="7" ry="6" fill="#1c3510" />
        </g>
    );
}

function ServerRack({ x, y }: { x: number; y: number }) {
    const leds = ['#00ff88', '#00d4ff', '#00ff88', '#ffd93d', '#00d4ff'];
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="28" height="72" rx="1" fill="#060d18" stroke="#102030" strokeWidth="1" />
            {leds.map((c, i) => (
                <g key={i}>
                    <rect x="2" y={2 + i * 14} width="24" height="11" rx="1" fill="#0a1828" />
                    <rect x="4" y={4 + i * 14} width="14" height="1" fill={`${c}22`} />
                    <rect x="4" y={7 + i * 14} width="10" height="1" fill={`${c}18`} />
                    <circle cx="23" cy={8 + i * 14} r="2" fill={c} opacity="0.9" />
                </g>
            ))}
            <rect x="0" y="70" width="28" height="2" fill="#0a1828" />
        </g>
    );
}

function DBRack({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="30" height="72" rx="1" fill="#060d16" stroke="#0a2020" strokeWidth="1" />
            {[0, 1, 2, 3].map(i => (
                <g key={i}>
                    <rect x="2" y={2 + i * 17} width="26" height="14" rx="1" fill="#081520" />
                    <ellipse cx="15" cy={7 + i * 17} rx="7" ry="2.5" fill="#0e2818" stroke="#00ff8830" strokeWidth="1" />
                    <rect x="8" y={7 + i * 17} width="14" height="5" fill="#0e2818" />
                    <ellipse cx="15" cy={12 + i * 17} rx="7" ry="2.5" fill="#0c2214" stroke="#00ff8830" strokeWidth="1" />
                    <circle cx="25" cy={9 + i * 17} r="2" fill="#00ff88" opacity="0.85" />
                </g>
            ))}
        </g>
    );
}

function MeetingTable({ x, y }: { x: number; y: number }) {
    const chairs = [
        { cx: 0, cy: -34 }, { cx: 26, cy: -18 }, { cx: 26, cy: 18 },
        { cx: 0, cy: 34 }, { cx: -26, cy: 18 }, { cx: -26, cy: -18 },
    ];
    return (
        <g transform={`translate(${x},${y})`}>
            {chairs.map((c, i) => (
                <ellipse key={i} cx={c.cx} cy={c.cy} rx="9" ry="7"
                    fill="#0b1a0b" stroke="#1e4a2244" strokeWidth="1" />
            ))}
            <ellipse cx="0" cy="0" rx="22" ry="27" fill="#0d1e0d" stroke="#1e4a2244" strokeWidth="2" />
            <ellipse cx="0" cy="0" rx="18" ry="23" fill="#0f200f" />
        </g>
    );
}

function Whiteboard({ x, y, w = 110, h = 58 }: { x: number; y: number; w?: number; h?: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width={w} height={h} rx="2" fill="#09130a" stroke="#1c481e66" strokeWidth="1" />
            <rect x="2" y="2" width={w - 4} height={h - 4} rx="1" fill="#0c190d" />
            <rect x="6" y="8"  width="32" height="1" fill="#33882244" />
            <rect x="6" y="12" width="24" height="1" fill="#33882233" />
            <rect x="6" y="16" width="38" height="1" fill="#33882244" />
            <rect x="6" y="20" width="20" height="1" fill="#33882222" />
            {/* box diagram */}
            <rect x={w - 38} y="7"  width="16" height="11" rx="1" fill="#0a1a0a" stroke="#33882244" strokeWidth="1" />
            <rect x={w - 38} y="24" width="16" height="11" rx="1" fill="#0a1a0a" stroke="#33882244" strokeWidth="1" />
            <line x1={w - 30} y1="18" x2={w - 30} y2="24" stroke="#33882244" strokeWidth="1" />
            <rect x="0" y={h - 5} width={w} height="5" rx="1" fill="#152215" />
        </g>
    );
}

function SprintBoard({ x, y }: { x: number; y: number }) {
    const cols = ['TODO', 'WIP', 'REVIEW', 'DONE'];
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="168" height="42" rx="1" fill="#0a130a" stroke="#1c481e33" strokeWidth="1" />
            {cols.map((label, i) => (
                <g key={i}>
                    <rect x={2 + i * 41} y="2" width="39" height="38" rx="1" fill="#0d180d" stroke="#33883322" strokeWidth="1" />
                    <text x={21 + i * 41} y="11" textAnchor="middle"
                        fill="#33883360" fontSize="5" fontFamily="monospace">{label}</text>
                    {i < 2 && <rect x={5 + i * 41} y="15" width="33" height="7" rx="1" fill="#162616" stroke="#33883333" strokeWidth="1" />}
                    {i === 0 && <rect x={5 + i * 41} y="25" width="33" height="7" rx="1" fill="#162616" stroke="#33883333" strokeWidth="1" />}
                </g>
            ))}
        </g>
    );
}

function Bookshelf({ x, y, w = 90 }: { x: number; y: number; w?: number }) {
    const cols = ['#1a1060', '#102020', '#1a1020', '#102030', '#1a1060', '#0e1830', '#1a2010', '#100a20'];
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width={w} height="24" rx="1" fill="#0b0b1e" stroke="#1e1e4033" strokeWidth="1" />
            {cols.slice(0, Math.floor(w / 11)).map((c, i) => (
                <rect key={i} x={3 + i * 11} y="2" width="8" height="20" rx="1" fill={c} />
            ))}
        </g>
    );
}

function Couch({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="85" height="38" rx="3" fill="#0e0c28" stroke="#2a2a4855" strokeWidth="1" />
            <rect x="2" y="2" width="81" height="17" rx="2" fill="#131132" />
            <rect x="2" y="20" width="13" height="18" rx="2" fill="#131132" />
            <rect x="70" y="20" width="13" height="18" rx="2" fill="#131132" />
            <rect x="17" y="20" width="24" height="18" rx="2" fill="#10102a" />
            <rect x="44" y="20" width="24" height="18" rx="2" fill="#10102a" />
        </g>
    );
}

function FilingCabinet({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="20" height="30" rx="1" fill="#0b0b1e" stroke="#202044" strokeWidth="1" />
            <rect x="2" y="2" width="16" height="10" rx="1" fill="#090918" stroke="#20204433" strokeWidth="1" />
            <rect x="2" y="16" width="16" height="10" rx="1" fill="#090918" stroke="#20204433" strokeWidth="1" />
            <rect x="7" y="6" width="6" height="2" rx="1" fill="#3344aa55" />
            <rect x="7" y="20" width="6" height="2" rx="1" fill="#3344aa55" />
        </g>
    );
}

function CoffeeMachine({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="28" height="40" rx="2" fill="#14082a" stroke="#6622aa33" strokeWidth="1" />
            <rect x="2" y="2" width="24" height="14" rx="1" fill="#0d0520" />
            <rect x="4" y="4" width="20" height="10" rx="1" fill="#22083a" />
            <rect x="6" y="6" width="5" height="6" fill="#c084fc22" />
            <circle cx="14" cy="24" r="5" fill="#090312" stroke="#6622aa44" strokeWidth="1" />
            <circle cx="14" cy="24" r="2.5" fill="#1a0828" />
            <rect x="6" y="32" width="16" height="5" rx="1" fill="#22083a" />
            <path d="M 8 0 Q 10 -4 8 -8" stroke="#ffffff18" strokeWidth="1" fill="none" />
            <path d="M 16 0 Q 18 -5 16 -9" stroke="#ffffff14" strokeWidth="1" fill="none" />
        </g>
    );
}

function BreakTable({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="62" height="40" rx="3" fill="#0f0820" stroke="#6622aa22" strokeWidth="1" />
            <circle cx="31" cy="20" r="12" fill="#130a28" stroke="#6622aa18" strokeWidth="1" />
            <rect x="4" y="-10" width="14" height="10" rx="2" fill="#180b28" stroke="#6622aa22" strokeWidth="1" />
            <rect x="44" y="-10" width="14" height="10" rx="2" fill="#180b28" stroke="#6622aa22" strokeWidth="1" />
            <rect x="4" y="40" width="14" height="10" rx="2" fill="#180b28" stroke="#6622aa22" strokeWidth="1" />
            <rect x="44" y="40" width="14" height="10" rx="2" fill="#180b28" stroke="#6622aa22" strokeWidth="1" />
        </g>
    );
}

function NetworkPanel({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="130" height="16" rx="1" fill="#050c18" stroke="#00d4ff22" strokeWidth="1" />
            {Array.from({ length: 13 }, (_, i) => (
                <circle key={i} cx={7 + i * 9} cy="8" r="2.5"
                    fill={i % 3 === 0 ? '#00d4ff55' : '#00d4ff22'} />
            ))}
        </g>
    );
}

function TestBench({ x, y }: { x: number; y: number }) {
    return (
        <g transform={`translate(${x},${y})`}>
            <rect x="0" y="0" width="55" height="34" rx="2" fill="#080f0a" stroke="#22882244" strokeWidth="1" />
            <rect x="2" y="2" width="30" height="20" rx="1" fill="#0c170e" />
            <rect x="4" y="4" width="26" height="16" rx="1" fill="#0e1e10" />
            <rect x="5" y="7"  width="12" height="1" fill="#33882244" />
            <rect x="5" y="10" width="18" height="1" fill="#33882233" />
            <rect x="5" y="13" width="9"  height="1" fill="#33882244" />
            <rect x="5" y="16" width="14" height="1" fill="#33882222" />
            {/* LED indicators */}
            <circle cx="38" cy="8"  r="2" fill="#00ff88" opacity="0.9" />
            <circle cx="44" cy="8"  r="2" fill="#ffd93d" opacity="0.8" />
            <circle cx="50" cy="8"  r="2" fill="#ff4455" opacity="0.6" />
            <rect x="35" y="14" width="18" height="8" rx="1" fill="#0a1a0c" stroke="#33882233" strokeWidth="1" />
            <text x="44" y="21" textAnchor="middle" fill="#33882255" fontSize="5" fontFamily="monospace">PASS</text>
            <rect x="2" y="26" width="51" height="6" rx="1" fill="#0c170e" stroke="#22882233" strokeWidth="1" />
        </g>
    );
}

// ─── Desk (top-down view, used in agent unit) ─────────────────────────────────
function TopDownDesk({ color = '#00d4ff' }: { color?: string }) {
    return (
        <svg width="82" height="42" viewBox="0 0 82 42"
            style={{ imageRendering: 'pixelated', display: 'block' }}>
            <rect x="0" y="0" width="82" height="38" rx="2" fill="#13132b" stroke={`${color}33`} strokeWidth="1" />
            <rect x="0" y="35" width="82" height="3" rx="1" fill="#0d0d20" />
            {/* Monitor */}
            <rect x="3" y="2" width="32" height="22" rx="1" fill="#090918" stroke={`${color}44`} strokeWidth="1" />
            <rect x="5" y="4" width="28" height="18" rx="1" fill={`${color}08`} />
            <rect x="7" y="7"  width="12" height="1" fill={`${color}70`} />
            <rect x="7" y="10" width="18" height="1" fill={`${color}50`} />
            <rect x="7" y="13" width="9"  height="1" fill={`${color}40`} />
            <rect x="7" y="16" width="15" height="1" fill={`${color}32`} />
            <rect x="7" y="19" width="11" height="1" fill={`${color}26`} />
            {/* Keyboard */}
            <rect x="40" y="16" width="36" height="16" rx="1" fill="#0e0e20" stroke={`${color}22`} strokeWidth="1" />
            <rect x="42" y="18" width="4" height="2" fill={`${color}26`} />
            <rect x="48" y="18" width="4" height="2" fill={`${color}26`} />
            <rect x="54" y="18" width="4" height="2" fill={`${color}26`} />
            <rect x="60" y="18" width="6" height="2" fill={`${color}26`} />
            <rect x="42" y="22" width="7" height="2" fill={`${color}26`} />
            <rect x="51" y="22" width="7" height="2" fill={`${color}26`} />
            <rect x="60" y="22" width="5" height="2" fill={`${color}26`} />
            <rect x="42" y="26" width="24" height="2" fill={`${color}20`} />
            {/* Mouse */}
            <ellipse cx="40" cy="9" rx="4" ry="5" fill="#0c0c1e" stroke={`${color}22`} strokeWidth="1" />
            {/* Mug */}
            <circle cx="74" cy="7" r="4" fill="#0c0c1e" stroke={`${color}33`} strokeWidth="1" />
            <circle cx="74" cy="7" r="2" fill={`${color}18`} />
            {/* Cable */}
            <path d="M 35 17 Q 38 24 40 21" stroke={`${color}28`} strokeWidth="1" fill="none" />
        </svg>
    );
}

// ─── Floor plan SVG ───────────────────────────────────────────────────────────
function FloorPlan() {
    return (
        <svg
            width="100%" height="100%"
            viewBox={`0 0 ${SW} ${SH}`}
            preserveAspectRatio="none"
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
        >
            {/* ── Room fills ── */}

            {/* Lead Office — top-left, premium dark navy */}
            <rect x="0" y="0" width="215" height="230" fill="#0c0c22" />
            <rect x="8" y="8" width="199" height="215" fill="#0e0e28" />
            {Array.from({ length: 5 }, (_, i) => (
                <line key={`lf-${i}`} x1="8" y1={8 + i * 43} x2="207" y2={8 + i * 43}
                    stroke="#181840" strokeWidth="0.5" opacity="0.9" />
            ))}

            {/* Ops / Planning room — bottom-left, teal-dark */}
            <rect x="0" y="230" width="215" height="250" fill="#080f0f" />
            {Array.from({ length: 5 }, (_, col) =>
                Array.from({ length: 6 }, (_, row) => (
                    <rect key={`op-${col}-${row}`}
                        x={6 + col * 40} y={236 + row * 40}
                        width="2" height="2" fill="#0e2828" opacity="0.7" />
                ))
            )}

            {/* Engineering Hub — center top, dark blue-grey */}
            <rect x="215" y="0" width="425" height="295" fill="#10102a" />
            {Array.from({ length: 10 }, (_, col) =>
                Array.from({ length: 7 }, (_, row) => (
                    <rect key={`eh-${col}-${row}`}
                        x={219 + col * 42} y={4 + row * 42}
                        width="2" height="2" fill="#1a1a42" opacity="0.55" />
                ))
            )}

            {/* QA Lab — center bottom, slightly green */}
            <rect x="215" y="295" width="425" height="185" fill="#090f0a" />
            {Array.from({ length: 10 }, (_, col) =>
                Array.from({ length: 4 }, (_, row) => (
                    <rect key={`qa-${col}-${row}`}
                        x={219 + col * 42} y={299 + row * 44}
                        width="2" height="2" fill="#122018" opacity="0.6" />
                ))
            )}

            {/* Break Lounge — top-right, warm purple */}
            <rect x="640" y="0" width="180" height="295" fill="#0e0820" />

            {/* Server / Data Center — bottom-right, cold dark blue */}
            <rect x="640" y="295" width="180" height="185" fill="#050a12" />
            {Array.from({ length: 4 }, (_, col) =>
                Array.from({ length: 4 }, (_, row) => (
                    <rect key={`sv-${col}-${row}`}
                        x={643 + col * 42} y={298 + row * 42}
                        width="40" height="40" fill="none" stroke="#0a1c2a" strokeWidth="0.5" />
                ))
            )}

            {/* ── NEW rooms: Security Ops, Compliance, DevOps ── */}

            {/* Security Ops — top-right, dark with neon green */}
            <rect x="820" y="0" width="140" height="240" fill="#060e08" />
            {Array.from({ length: 3 }, (_, col) =>
                Array.from({ length: 5 }, (_, row) => (
                    <rect key={`sec-${col}-${row}`}
                        x={824 + col * 44} y={4 + row * 46}
                        width="2" height="2" fill="#0a2010" opacity="0.7" />
                ))
            )}

            {/* Compliance — top-far-right, formal gold/blue */}
            <rect x="960" y="0" width="140" height="240" fill="#0a0a14" />
            {Array.from({ length: 3 }, (_, col) =>
                Array.from({ length: 5 }, (_, row) => (
                    <rect key={`aud-${col}-${row}`}
                        x={964 + col * 44} y={4 + row * 46}
                        width="2" height="2" fill="#181830" opacity="0.6" />
                ))
            )}

            {/* DevOps / Infra — bottom-right, warm orange tint */}
            <rect x="820" y="240" width="280" height="240" fill="#0e0c06" />
            {Array.from({ length: 6 }, (_, col) =>
                Array.from({ length: 5 }, (_, row) => (
                    <rect key={`dv-${col}-${row}`}
                        x={824 + col * 44} y={244 + row * 46}
                        width="2" height="2" fill="#221a08" opacity="0.6" />
                ))
            )}

            {/* ── Outer walls ── */}
            <rect x="0" y="0" width="1100" height="5" fill="#252558" />
            <rect x="0" y="475" width="1100" height="5" fill="#1e1e48" />
            <rect x="0" y="0" width="5" height="480" fill="#252558" />
            <rect x="1095" y="0" width="5" height="480" fill="#1e1e48" />

            {/* ── Interior walls ── */}
            {/* Lead Office — east wall */}
            <rect x="212" y="0" width="4" height="192" fill="#2e2e6a" />
            {/* Glass door */}
            <line x1="212" y1="192" x2="212" y2="230" stroke="#00d4ff"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.5" />
            {/* Lead Office — south wall */}
            <rect x="0" y="227" width="215" height="4" fill="#2e2e6a" />

            {/* Ops room — east wall */}
            <rect x="212" y="230" width="4" height="250" fill="#1a4a2a" />
            {/* Ops door */}
            <line x1="212" y1="335" x2="212" y2="375" stroke="#44cc88"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.45" />

            {/* Engineering Hub — south wall */}
            <rect x="215" y="292" width="425" height="4" fill="#2a2a58" />

            {/* Break Lounge — west wall */}
            <rect x="637" y="0" width="4" height="260" fill="#2a1a50" />
            {/* Break Lounge door */}
            <line x1="637" y1="260" x2="637" y2="295" stroke="#c084fc"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.4" />

            {/* Server Room — west wall */}
            <rect x="637" y="295" width="4" height="185" fill="#1a2a3a" />

            {/* QA / Server horizontal */}
            <rect x="640" y="292" width="180" height="4" fill="#1a2a3a" />

            {/* Engineering Hub soft dividers (row & column grid lines) */}
            <line x1="420" y1="5"   x2="420" y2="290" stroke="#1c1c46" strokeWidth="1.5" opacity="0.55" />
            <line x1="217" y1="160" x2="638" y2="160" stroke="#1c1c46" strokeWidth="1.5" opacity="0.4" />

            {/* ── Interior walls — new rooms ── */}
            {/* Security Ops / Compliance — west wall */}
            <rect x="817" y="0" width="4" height="480" fill="#1a2a1a" />
            {/* Security Ops door */}
            <line x1="817" y1="180" x2="817" y2="240" stroke="#00ff55"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.4" />
            {/* Security Ops / Compliance — dividing wall */}
            <rect x="957" y="0" width="4" height="240" fill="#1a1a2a" />
            {/* Compliance door */}
            <line x1="957" y1="180" x2="957" y2="240" stroke="#ccaa44"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.4" />
            {/* Security/Compliance — south wall (DevOps boundary) */}
            <rect x="820" y="237" width="280" height="4" fill="#1a180a" />
            {/* DevOps door */}
            <line x1="817" y1="330" x2="817" y2="390" stroke="#ff8c42"
                strokeWidth="2" strokeDasharray="6,4" opacity="0.4" />

            {/* ── Room labels ── */}
            <text x="107" y="17" textAnchor="middle"
                fill="#4455cc" fontSize="8" fontFamily="monospace" opacity="0.7" letterSpacing="1">LEAD OFFICE</text>
            <text x="420" y="15" textAnchor="middle"
                fill="#282866" fontSize="8" fontFamily="monospace" opacity="0.5" letterSpacing="1">── ENGINEERING HUB ──</text>
            <text x="107" y="245" textAnchor="middle"
                fill="#1e5a38" fontSize="8" fontFamily="monospace" opacity="0.7" letterSpacing="1">OPS / PLANNING</text>
            <text x="420" y="308" textAnchor="middle"
                fill="#1a4a22" fontSize="8" fontFamily="monospace" opacity="0.65" letterSpacing="1">QA LAB</text>
            <text x="720" y="308" textAnchor="middle"
                fill="#0e2a40" fontSize="8" fontFamily="monospace" opacity="0.65" letterSpacing="1">DATA CENTER</text>
            <text x="728" y="14" textAnchor="middle"
                fill="#3a1a62" fontSize="8" fontFamily="monospace" opacity="0.6" letterSpacing="1">BREAK LOUNGE</text>
            <text x="890" y="14" textAnchor="middle"
                fill="#0a2810" fontSize="8" fontFamily="monospace" opacity="0.75" letterSpacing="1">SECURITY OPS</text>
            <text x="1030" y="14" textAnchor="middle"
                fill="#282010" fontSize="8" fontFamily="monospace" opacity="0.7" letterSpacing="1">COMPLIANCE</text>
            <text x="960" y="252" textAnchor="middle"
                fill="#2a1e04" fontSize="8" fontFamily="monospace" opacity="0.7" letterSpacing="1">── DEVOPS / INFRA ──</text>

            {/* ── Decorations: Lead Office ── */}
            <Bookshelf x={10} y={200} w={90} />
            <Couch x={10} y={152} />
            <FilingCabinet x={178} y={148} />
            <FilingCabinet x={178} y={183} />
            <Plant x={18} y={18} />
            <Plant x={194} y={18} />

            {/* ── Decorations: Ops / Planning ── */}
            <MeetingTable x={107} y={415} />
            <Whiteboard x={10} y={238} w={115} h={56} />
            <SprintBoard x={18} y={435} />
            <Plant x={194} y={462} />
            <Plant x={12} y={462} />

            {/* ── Decorations: Engineering Hub ── */}
            {/* Corner plants */}
            <Plant x={226} y={285} />
            <Plant x={626} y={285} />
            <Plant x={626} y={12} />
            {/* Floor cable traces */}
            <path d="M 315 148 Q 325 200 315 248" stroke="#6bcbff14" strokeWidth="2" fill="none" strokeDasharray="4,9" />
            <path d="M 515 148 Q 525 200 515 248" stroke="#ffd93d14" strokeWidth="2" fill="none" strokeDasharray="4,9" />
            <path d="M 213 140 Q 265 140 313 138" stroke="#00ff8810" strokeWidth="1.5" fill="none" strokeDasharray="4,8" />
            {/* Row labels inside hub */}
            <text x="317" y="155" textAnchor="middle"
                fill="#6bcbff18" fontSize="7" fontFamily="monospace">BACKEND</text>
            <text x="517" y="155" textAnchor="middle"
                fill="#ffd93d18" fontSize="7" fontFamily="monospace">FRONTEND</text>
            <text x="317" y="278" textAnchor="middle"
                fill="#818cf818" fontSize="7" fontFamily="monospace">ARCHITECT</text>
            <text x="517" y="278" textAnchor="middle"
                fill="#34d39918" fontSize="7" fontFamily="monospace">DBA</text>

            {/* ── Decorations: QA Lab ── */}
            <Whiteboard x={218} y={298} w={82} h={48} />
            <TestBench x={530} y={370} />
            <TestBench x={530} y={412} />
            <Plant x={218} y={466} />
            <Plant x={594} y={466} />
            {/* QA ceiling light glow */}
            <ellipse cx="415" cy="340" rx="80" ry="25" fill="#00ff88" opacity="0.02" />

            {/* ── Decorations: Break Lounge ── */}
            <CoffeeMachine x={672} y={22} />
            <BreakTable x={666} y={128} />
            <Plant x={800} y={22} />
            <Plant x={648} y={284} />
            {/* Snack shelf */}
            <rect x="649" y="60" width="8" height="58" rx="1" fill="#0e0820" stroke="#6622aa22" strokeWidth="1" />
            {[0, 1, 2, 3].map(i => (
                <rect key={i} x="650" y={62 + i * 14} width="6" height="11" rx="1" fill="#180b28" />
            ))}
            {/* TV/monitor on wall */}
            <rect x="650" y="240" width="80" height="46" rx="2" fill="#080518" stroke="#6622aa33" strokeWidth="1" />
            <rect x="652" y="242" width="76" height="42" rx="1" fill="#100830" />
            <rect x="655" y="245" width="70" height="36" rx="1" fill="#0d062a" />
            <text x="690" y="266" textAnchor="middle" fill="#6622aa44" fontSize="7" fontFamily="monospace">OFFICE TV</text>

            {/* ── Decorations: Data Center ── */}
            <ServerRack x={651} y={310} />
            <ServerRack x={687} y={310} />
            <DBRack x={724} y={310} />
            <DBRack x={762} y={310} />
            <NetworkPanel x={648} y={400} />
            {/* Cooling strip */}
            <rect x="648" y="422" width="150" height="8" rx="1" fill="#050a12" stroke="#00d4ff22" strokeWidth="1" />
            <text x="723" y="429" textAnchor="middle" fill="#00d4ff22" fontSize="5" fontFamily="monospace">COOLING UNIT</text>
            {/* Floor UPS */}
            <rect x="648" y="436" width="60" height="28" rx="1" fill="#060c18" stroke="#00d4ff22" strokeWidth="1" />
            <text x="678" y="452" textAnchor="middle" fill="#00d4ff30" fontSize="6" fontFamily="monospace">UPS</text>
            <circle cx="720" cy="460" r="14" fill="#060c18" stroke="#00d4ff22" strokeWidth="1" />
            <circle cx="720" cy="460" r="9" fill="#08101e" stroke="#00d4ff18" strokeWidth="1" />
            <line x1="714" y1="454" x2="720" y2="460" stroke="#00d4ff55" strokeWidth="1.5" />
            <line x1="720" y1="460" x2="726" y2="458" stroke="#00d4ff44" strokeWidth="1" />

            {/* ── Corner plants (outer) ── */}
            <Plant x={18} y={468} s={1.2} />
            <Plant x={1076} y={468} s={1.2} />

            {/* ── Decorations: Security Ops ── */}
            {/* Threat monitor wall */}
            <rect x="824" y="22" width="76" height="46" rx="2" fill="#050e07" stroke="#00ff5522" strokeWidth="1" />
            <rect x="826" y="24" width="72" height="42" rx="1" fill="#070f08" />
            <rect x="829" y="27" width="66" height="36" rx="1" fill="#04080504" />
            {/* scan lines on monitor */}
            {Array.from({ length: 5 }, (_, i) => (
                <rect key={`sm-${i}`} x="830" y={29 + i * 7} width="40" height="1" fill="#00ff5518" />
            ))}
            <circle cx="880" cy="38" r="3" fill="#00ff55" opacity="0.7" />
            <circle cx="887" cy="38" r="3" fill="#ff4444" opacity="0.5" />
            <text x="870" y="57" textAnchor="middle" fill="#00ff5530" fontSize="5" fontFamily="monospace">THREAT MONITOR</text>
            {/* Lock icon decoration */}
            <rect x="906" y="75" width="22" height="16" rx="2" fill="#060e08" stroke="#00ff5530" strokeWidth="1" />
            <path d="M 912 75 Q 912 66 917 66 Q 922 66 922 75" stroke="#00ff5530" strokeWidth="1.5" fill="none" />
            {/* Terminal screens */}
            <rect x="824" y="145" width="50" height="34" rx="1" fill="#050e07" stroke="#00ff5518" strokeWidth="1" />
            <rect x="826" y="147" width="46" height="30" rx="1" fill="#070f09" />
            {Array.from({ length: 4 }, (_, i) => (
                <rect key={`st-${i}`} x="828" y={150 + i * 7} width={20 + (i % 2) * 10} height="1" fill="#00ff5528" />
            ))}
            <Plant x={934} y={225} />

            {/* ── Decorations: Compliance ── */}
            {/* Bookshelf with law books */}
            <Bookshelf x={964} y={180} w={80} />
            {/* Certificate frame */}
            <rect x="966" y="22" width="60" height="44" rx="2" fill="#0a0a14" stroke="#ccaa4430" strokeWidth="1" />
            <rect x="968" y="24" width="56" height="40" rx="1" fill="#0c0c18" />
            <rect x="970" y="26" width="52" height="36" rx="1" fill="none" stroke="#ccaa4420" strokeWidth="1" />
            <text x="996" y="40" textAnchor="middle" fill="#ccaa4430" fontSize="5" fontFamily="monospace">COMPLIANCE</text>
            <text x="996" y="48" textAnchor="middle" fill="#ccaa4425" fontSize="5" fontFamily="monospace">CERTIFIED</text>
            <text x="996" y="56" textAnchor="middle" fill="#ccaa4420" fontSize="8" fontFamily="monospace">✓</text>
            {/* Filing cabinets */}
            <FilingCabinet x={1062} y={60} />
            <FilingCabinet x={1062} y={94} />
            {/* Audit checklist board */}
            <rect x="964" y="76" width="82" height="90" rx="2" fill="#090914" stroke="#ccaa4422" strokeWidth="1" />
            {Array.from({ length: 7 }, (_, i) => (
                <g key={`cl-${i}`}>
                    <rect x="968" y={80 + i * 12} width="6" height="6" rx="1" fill="#0c0c1e" stroke="#ccaa4425" strokeWidth="1" />
                    <rect x="978" y={83 + i * 12} width={20 + (i % 3) * 8} height="1" fill="#ccaa4420" />
                </g>
            ))}
            <Plant x={1078} y={220} />

            {/* ── Decorations: DevOps / Infra ── */}
            {/* CI/CD pipeline diagram */}
            <rect x="824" y="258" width="260" height="50" rx="2" fill="#0c0a04" stroke="#ff8c4218" strokeWidth="1" />
            {['BUILD', 'TEST', 'PUSH', 'DEPLOY'].map((label, i) => (
                <g key={`pipe-${i}`}>
                    <rect x={830 + i * 64} y="262" width="50" height="42" rx="2"
                        fill="#110e04" stroke="#ff8c4222" strokeWidth="1" />
                    <text x={855 + i * 64} y="281" textAnchor="middle"
                        fill="#ff8c4240" fontSize="5" fontFamily="monospace">{label}</text>
                    <circle cx={855 + i * 64} cy="292" r="5"
                        fill={i === 0 ? '#00ff8840' : '#ff8c4230'} />
                    {i < 3 && (
                        <line x1={880 + i * 64} y1="283" x2={890 + i * 64} y2="283"
                            stroke="#ff8c4230" strokeWidth="1.5"
                            markerEnd="url(#arrow)" />
                    )}
                </g>
            ))}
            {/* Server rack for container infra */}
            <ServerRack x={824} y={330} />
            <ServerRack x={860} y={330} />
            {/* Monitoring screen */}
            <rect x="906" y="328" width="80" height="52" rx="2" fill="#0a0804" stroke="#ff8c4222" strokeWidth="1" />
            <rect x="908" y="330" width="76" height="48" rx="1" fill="#0c0a06" />
            {/* Heartbeat line */}
            <polyline points="910,354 920,354 923,344 926,364 929,354 939,354 942,346 945,362 948,354 978,354"
                stroke="#ff8c4260" strokeWidth="1" fill="none" />
            <text x="946" y="370" textAnchor="middle" fill="#ff8c4230" fontSize="5" fontFamily="monospace">METRICS</text>
            {/* Network cables traces */}
            <path d="M 860 330 Q 870 310 880 330" stroke="#ff8c4214" strokeWidth="1.5" fill="none" strokeDasharray="3,6" />
            <path d="M 860 330 Q 880 350 900 330" stroke="#ff8c4210" strokeWidth="1" fill="none" strokeDasharray="3,6" />
            <Plant x={1072} y={460} />
            <Plant x={828} y={460} />

            {/* ── Neon sign ── */}
            <rect x="220" y="1" width="210" height="13" rx="2"
                fill="#07071a" stroke="#00d4ff" strokeWidth="1" opacity="0.9" />
            <text x="325" y="10" textAnchor="middle"
                fill="#00d4ff" fontSize="7" fontFamily="monospace" letterSpacing="2">THE OFFICE · AI TEAM v3.0</text>

            {/* ── Ceiling accent lights ── */}
            {/* Lead Office */}
            <rect x="75" y="0" width="64" height="3" rx="1" fill="#ff6b6b" opacity="0.22" />
            <ellipse cx="107" cy="12" rx="50" ry="18" fill="#ff6b6b" opacity="0.025" />
            {/* Backend zone */}
            <rect x="285" y="0" width="64" height="3" rx="1" fill="#6bcbff" opacity="0.22" />
            <ellipse cx="317" cy="12" rx="50" ry="18" fill="#6bcbff" opacity="0.025" />
            {/* Frontend zone */}
            <rect x="485" y="0" width="64" height="3" rx="1" fill="#ffd93d" opacity="0.22" />
            <ellipse cx="517" cy="12" rx="50" ry="18" fill="#ffd93d" opacity="0.025" />
            {/* Architect zone */}
            <rect x="285" y="157" width="64" height="3" rx="1" fill="#818cf8" opacity="0.18" />
            {/* DBA zone */}
            <rect x="485" y="157" width="64" height="3" rx="1" fill="#34d399" opacity="0.18" />
            {/* QA Lab */}
            <rect x="360" y="292" width="100" height="3" rx="1" fill="#00ff88" opacity="0.2" />
            <ellipse cx="415" cy="304" rx="65" ry="16" fill="#00ff88" opacity="0.02" />
            {/* Ops room */}
            <rect x="48" y="227" width="118" height="3" rx="1" fill="#44dd88" opacity="0.18" />
            {/* Break Lounge */}
            <rect x="680" y="0" width="64" height="3" rx="1" fill="#c084fc" opacity="0.22" />
            <ellipse cx="712" cy="12" rx="50" ry="18" fill="#c084fc" opacity="0.025" />
            {/* Security Ops zone — neon green */}
            <rect x="850" y="0" width="64" height="3" rx="1" fill="#00ff55" opacity="0.2" />
            <ellipse cx="882" cy="12" rx="50" ry="18" fill="#00ff55" opacity="0.022" />
            {/* Compliance zone — gold */}
            <rect x="990" y="0" width="64" height="3" rx="1" fill="#e0c060" opacity="0.2" />
            <ellipse cx="1022" cy="12" rx="50" ry="18" fill="#e0c060" opacity="0.02" />
            {/* DevOps zone — orange */}
            <rect x="910" y="237" width="100" height="3" rx="1" fill="#ff8c42" opacity="0.2" />
            <ellipse cx="960" cy="250" rx="70" ry="16" fill="#ff8c42" opacity="0.02" />

            {/* ── Subtle scanlines ── */}
            {Array.from({ length: 16 }, (_, i) => (
                <rect key={`sl-${i}`} x="0" y={i * 30} width="1100" height="1"
                    fill="rgba(0,0,0,0.025)" />
            ))}
        </svg>
    );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export function OfficeScene({
    agents, onlineCount, speechBubbles, totalCost, connected,
}: OfficeSceneProps) {
    return (
        <div className="office-scene" style={{ position: 'relative', width: '100%', height: '100%' }}>
            <FloorPlan />

            {/* HUD badges */}
            <div className="scene-badge scene-badge-tl">
                <span className={`live-dot ${connected ? '' : 'offline'}`} />
                {connected ? 'LIVE' : 'OFFLINE'}
            </div>
            <div className="scene-badge scene-badge-tr">
                <span>💰</span> ${totalCost.toFixed(4)}
            </div>
            <div className="scene-badge scene-badge-bl">
                <span className="live-dot" />
                {onlineCount}/{agents.length} online
            </div>

            {/* Agent units */}
            {agents.map(agent => {
                const slot = AGENT_SLOTS[agent.agent_id];
                if (!slot) return null;
                const color = agent.config?.color ?? '#888';
                const bubble = speechBubbles[agent.agent_id];

                return (
                    <div
                        key={agent.agent_id}
                        className="agent-unit"
                        style={{
                            left: `${(slot.x / SW) * 100}%`,
                            top: `${(slot.y / SH) * 100}%`,
                            '--agent-color': color,
                        } as React.CSSProperties}
                    >
                        {bubble && (
                            <div
                                key={bubble.key}
                                className="speech-bubble"
                                style={{ '--bubble-color': color } as React.CSSProperties}
                            >
                                <span className="bubble-text">{bubble.text}</span>
                                <div className="bubble-tail" />
                            </div>
                        )}

                        <div className="agent-sprite-container">
                            <div
                                className={`agent-glow-ring status-${agent.status}`}
                                style={{ '--glow': color } as React.CSSProperties}
                            />
                            <AgentSprite agentId={agent.agent_id} status={agent.status} />
                        </div>

                        <div className="agent-desk-container">
                            <TopDownDesk color={color} />
                        </div>

                        <div className="agent-label">
                            <span className="agent-name" style={{ color }}>
                                {agent.config?.name ?? agent.agent_id}
                            </span>
                            <span className={`agent-status-tag status-${agent.status}`}>
                                {agent.status}
                            </span>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
