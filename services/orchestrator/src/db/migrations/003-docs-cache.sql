-- Migration 003 — Context7 Docs Cache
-- Almacena documentación técnica obtenida de Context7 para reutilización offline.
-- Safe to run multiple times (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS docs_cache (
    id              BIGSERIAL PRIMARY KEY,
    library_id      VARCHAR(255) NOT NULL,   -- Context7 library ID e.g. /vercel/next.js
    topic           VARCHAR(255) NOT NULL DEFAULT 'general',
    content         TEXT NOT NULL,
    tokens_est      INTEGER DEFAULT 0,       -- rough token estimate (chars / 4)
    fetched_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(library_id, topic)
);

CREATE INDEX IF NOT EXISTS idx_docs_cache_lookup ON docs_cache(library_id, topic);
CREATE INDEX IF NOT EXISTS idx_docs_cache_age    ON docs_cache(fetched_at DESC);
