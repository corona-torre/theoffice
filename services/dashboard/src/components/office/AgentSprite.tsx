'use client';

import React from 'react';

// ── Pixel Art Engine ──────────────────────────────────────────────────────
const PX = 6; // grid cell size in px  →  60×96px per sprite

// Base color palette (shared across all sprites)
const BASE_COLORS: Record<string, string> = {
    _: 'none',       // transparent
    s: '#f0c8a0',    // skin light
    S: '#d4a878',    // skin shadow
    e: '#111122',    // eye dark
    E: '#4488ff',    // eye highlight (small dot)
    m: '#c06050',    // mouth
    P: '#252540',    // pants
    p: '#1a1a30',    // pants shadow
    f: '#0a0a14',    // shoes
    w: '#ffffff',    // white
    W: '#cccccc',    // off-white
    g: '#88aaff',    // glasses frame
};

// Sprite rows: 10 wide × 16 tall → 40×64px
// Each character maps to a color key (agent-specific keys: H=hair, B=body, b=body-shadow, C=collar, A=accessory)
type SpriteFrame = string[];

// Status-specific animation class
const STATUS_ANIM: Record<string, string> = {
    working: 'sprite-working',
    thinking: 'sprite-thinking',
    error: 'sprite-error',
    idle: 'sprite-idle',
};

// ── Per-agent sprite definitions ───────────────────────────────────────────
interface AgentDef {
    colors: Record<string, string>;
    base: SpriteFrame;
    overlay?: SpriteFrame;   // rendered on top (accessories)
}

const AGENTS: Record<string, AgentDef> = {
    lead: {
        colors: {
            H: '#1a3a8a', // dark blue hair
            h: '#0f2060', // hair shadow
            B: '#1e4a90', // navy shirt
            b: '#122860', // shirt shadow
            C: '#ffffff', // white collar
            A: '#ff3355', // red tie
            a: '#cc2244', // tie shadow
        },
        base: [
            '__HHHh____',  // 0 - hair top
            '_HHHHhH___',  // 1 - hair
            '_HssssshH_',  // 2 - face sides
            '_HsEesshH_',  // 3 - eyes (E=left, e=right pupil)
            '_HssmsshH_',  // 4 - mouth
            '__HssshH__',  // 5 - chin
            '__CBBBCa__',  // 6 - collar + shirt + tie top
            '_CBBBBBa__',  // 7 - shoulders
            '_bBBBBBa__',  // 8 - body + tie
            '__bBBBba__',  // 9 - shirt bottom + tie bottom
            '__PPPPpp_',  // 10 - pants
            '__PP__PP__',  // 11 - legs gap
            '__PP__PP__',  // 12 - lower legs
            '__ff__ff__',  // 13 - shoes
            '_fff__fff_',  // 14 - shoe bottom
            '__________',  // 15 - ground
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '____A_____',  // tie
            '___AAA____',
            '___AAa____',
            '___Aaa____',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    backend: {
        colors: {
            H: '#334466',
            h: '#222244',
            B: '#2a5070',
            b: '#1e3850',
            C: '#44aacc',  // cyan collar/trim
            A: '#00ff88',  // terminal green badge
            a: '#00cc66',
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBCC__',
            '_BBBBBBB__',
            '_BbBBBBB__',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        // No overlay — accessories via base colors
    },

    frontend: {
        colors: {
            H: '#ff44aa',  // hot pink hair
            h: '#cc2288',
            B: '#6622aa',  // purple shirt
            b: '#441188',
            C: '#ffcc00',  // gold trim
            A: '#ff88cc',  // pink highlights
            a: '#dd66aa',
        },
        base: [
            '_hhHHHhh__',  // 0 - wide hair
            'hhHHHHHhh_',  // 1 - extra wide hair
            'hHsssssHH_',  // 2 - face
            '_HsEesshH_',  // 3 - eyes
            '_HssmsshH_',  // 4 - mouth
            '__HssshH__',  // 5 - chin
            '__CBBBC___',  // 6 - shirt
            '_CBBBBBBC_',  // 7 - shoulders
            '_ABBBBBBA_',  // 8 - body accent
            '__bBBBbb__',  // 9 - bottom
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
    },

    qa: {
        colors: {
            H: '#2a4a2a',
            h: '#1a301a',
            B: '#2a5a30',
            b: '#1e3e22',
            C: '#44cc66',  // green trim
            A: '#88aaff',  // blue glasses
            a: '#6688dd',
            G: '#aaccff',  // glasses lens tint
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HAAeAAhH_',  // glasses row (A = glasses frame, e = eyes inside)
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_bBBBBBBb_',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '___AAAAA__',  // glasses bar across
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    content: {
        colors: {
            H: '#aa6600',
            h: '#7a4400',
            B: '#aa8800',  // gold/amber shirt
            b: '#886600',
            C: '#ffdd00',  // bright yellow trim
            A: '#ffee00',  // star yellow
            a: '#ddbb00',
        },
        base: [
            '__AHHHa___',  // 0 - star on top of hair
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_bBBBBBBb_',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '____A_____',  // star point
            '___AAA____',  // star body
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    architect: {
        colors: {
            H: '#2a2060',  // dark indigo hair
            h: '#18103a',
            B: '#4a3a9a',  // indigo shirt
            b: '#322870',
            C: '#9988ff',  // light indigo trim
            A: '#c8c0ff',  // blueprint white
            a: '#a090ee',
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_bBBBBBBb_',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '___AAAA___',  // blueprint roll on body
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    dba: {
        colors: {
            H: '#1a4a2a',  // dark green hair
            h: '#0f2a18',
            B: '#1e6a40',  // emerald shirt
            b: '#144a2c',
            C: '#44dd88',  // bright green trim
            A: '#88ffcc',  // data stream teal
            a: '#55dd99',
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_bBBBBBBb_',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '___AAAA___',  // db cylinder icon
            '___AAAA___',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    scheduler: {
        colors: {
            H: '#5a3300',
            h: '#3a2000',
            B: '#7a4400',  // brown/rust shirt
            b: '#5a3000',
            C: '#ffaa00',  // amber trim
            A: '#ffcc44',  // clock/gear yellow
            a: '#ddaa22',
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_bBBBABBb_',  // A = watch/badge on body
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '____AAA___',  // gear/clock badge
            '___AAAAA__',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    // ── NEW AGENTS ─────────────────────────────────────────────────────────

    security: {
        colors: {
            H: '#0a1a0a',  // near-black green-tinted hair
            h: '#060e06',
            B: '#0e0e1c',  // almost-black hoodie (dark navy)
            b: '#08080e',
            C: '#141420',  // dark hood edge
            A: '#00ff55',  // neon green terminal badge
            a: '#00cc44',  // badge shadow
            D: '#1a2a1a',  // hoodie accent seam
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_CsssssCH_',  // hood sides framing face (C = dark hood)
            '_HsEesshH_',
            '_HssmsshH_',
            '__CssshC__',  // hood bottom sides
            '__CBBBCC__',  // hoodie chest / collar area
            '_CBBBBBBCC',  // hoodie wide
            '_BbBBBBBb_',  // body
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '___AAAA___',  // neon green badge (lock/terminal icon)
            '___aAAa___',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    auditor: {
        colors: {
            H: '#281808',  // dark brown/almost black hair
            h: '#180e04',
            B: '#2a2a3a',  // charcoal suit jacket
            b: '#1c1c28',
            C: '#e8e0cc',  // white shirt collar (light)
            A: '#ccaa44',  // gold monocle
            a: '#aa8822',
            T: '#101020',  // black tie
            t: '#080810',
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBTC___',  // collar + black tie
            '_CBBBBBBC_',
            '_bBBBBBBb_',
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '__________',
            '__________',
            '__________',
            '______AA__',  // monocle over right eye
            '__________',
            '__________',
            '____T_____',  // tie
            '___TTT____',
            '___Ttt____',
            '___Ttt____',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },

    devops: {
        colors: {
            H: '#1a1a22',  // dark hair
            h: '#0e0e16',
            B: '#1e3050',  // dark blue tech shirt
            b: '#141e38',
            C: '#2a4a7a',  // blue collar/trim
            A: '#ff8c42',  // orange CI pipeline badge
            a: '#cc6a28',
            N: '#e0e0f0',  // headset white
            n: '#a0a0b0',  // headset shadow
        },
        base: [
            '__HHHh____',
            '_HHHHhH___',
            '_HssssshH_',
            '_HsEesshH_',
            '_HssmsshH_',
            '__HssshH__',
            '__CBBBC___',
            '_CBBBBBBC_',
            '_BbBBBABBb',  // A = pipeline badge on chest
            '__bBBBbb__',
            '__PPPPpp_',
            '__PP__PP__',
            '__PP__PP__',
            '__ff__ff__',
            '_fff__fff_',
            '__________',
        ],
        overlay: [
            '___NNNn___',  // headset top band
            '__________',
            'N_________',  // left earpiece
            'N_________',
            '__________',
            '__________',
            '__________',
            '__________',
            '____AAAA__',  // orange CI badge
            '____aAAa__',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
            '__________',
        ],
    },
};

// Fallback for unknown agents
const DEFAULT_DEF: AgentDef = {
    colors: {
        H: '#666688', h: '#444466',
        B: '#445566', b: '#334455',
        C: '#8899aa', A: '#aabbcc', a: '#8899aa',
    },
    base: AGENTS.backend.base,
};

// ── Render helpers ─────────────────────────────────────────────────────────
function renderFrame(
    frame: SpriteFrame,
    colors: Record<string, string>,
    offsetX = 0,
    offsetY = 0,
): React.ReactNode[] {
    const rects: React.ReactNode[] = [];
    frame.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            const ch = row[x];
            if (ch === '_' || ch === ' ') continue;
            const fill = colors[ch] ?? BASE_COLORS[ch] ?? '#ff00ff';
            rects.push(
                <rect
                    key={`${offsetX}-${offsetY}-${x}-${y}`}
                    x={(offsetX + x) * PX}
                    y={(offsetY + y) * PX}
                    width={PX}
                    height={PX}
                    fill={fill}
                />
            );
        }
    });
    return rects;
}

// ── Public component ───────────────────────────────────────────────────────
interface AgentSpriteProps {
    agentId: string;
    status?: string;
    className?: string;
    style?: React.CSSProperties;
}

export function AgentSprite({ agentId, status = 'idle', className = '', style }: AgentSpriteProps) {
    const def = AGENTS[agentId] ?? DEFAULT_DEF;
    const allColors = { ...BASE_COLORS, ...def.colors };
    const animClass = STATUS_ANIM[status] ?? STATUS_ANIM.idle;

    // SVG canvas: 10 cols × 16 rows × 4px = 40×64
    const W = 10 * PX;  // 40
    const H = 16 * PX;  // 64

    return (
        <svg
            width={W}
            height={H}
            viewBox={`0 0 ${W} ${H}`}
            className={`agent-sprite-svg ${animClass} ${className}`}
            style={{ imageRendering: 'pixelated', ...style }}
        >
            {renderFrame(def.base, allColors)}
            {def.overlay && renderFrame(def.overlay, allColors)}
        </svg>
    );
}
