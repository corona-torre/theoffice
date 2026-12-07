-- Migration 002 — Phase 2: Agent Context Memory + LinkedIn Posts
-- Run this on existing instances. Safe to run multiple times (IF NOT EXISTS).

-- ── Agent Context Memory ───────────────────────────────────────────────────
-- Almacena el historial de conversación de cada agente por request.
-- Permite que los agentes "recuerden" el contexto de una tarea en curso.
CREATE TABLE IF NOT EXISTS agent_context (
    id          BIGSERIAL PRIMARY KEY,
    agent_id    VARCHAR(50) NOT NULL,
    request_id  UUID NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    role        VARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant')),
    content     TEXT NOT NULL,
    seq         INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_context_seq
    ON agent_context(agent_id, request_id, seq);

CREATE INDEX IF NOT EXISTS idx_agent_context_lookup
    ON agent_context(agent_id, request_id);

-- ── LinkedIn Posts ─────────────────────────────────────────────────────────
-- Trackea posts generados por el Content Agent y su estado de publicación.
CREATE TABLE IF NOT EXISTS linkedin_posts (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id          UUID REFERENCES tasks(id) ON DELETE SET NULL,
    request_id       UUID REFERENCES requests(id) ON DELETE SET NULL,
    content          TEXT NOT NULL,
    hashtags         JSONB DEFAULT '[]'::jsonb,
    linkedin_post_id VARCHAR(255),
    status           VARCHAR(20) DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'failed')),
    error_message    TEXT,
    published_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_request
    ON linkedin_posts(request_id);

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_status
    ON linkedin_posts(status);
