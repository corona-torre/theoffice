CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source VARCHAR(50) NOT NULL,
    channel_id VARCHAR(100),
    user_id VARCHAR(100),
    content TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'received',
    priority INTEGER DEFAULT 5,
    assigned_to VARCHAR(50),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID REFERENCES requests(id) ON DELETE CASCADE,
    agent_id VARCHAR(50) NOT NULL,
    type VARCHAR(50) NOT NULL,
    description TEXT NOT NULL,
    status VARCHAR(20) DEFAULT 'pending',
    input_data JSONB,
    output_data JSONB,
    parent_task_id UUID REFERENCES tasks(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE TABLE activity_log (
    id BIGSERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    agent_id VARCHAR(50) NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    request_id UUID REFERENCES requests(id) ON DELETE SET NULL,
    task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
    message TEXT,
    metadata JSONB,
    tokens_input INTEGER DEFAULT 0,
    tokens_output INTEGER DEFAULT 0,
    cost_usd DECIMAL(10,6) DEFAULT 0
);

CREATE TABLE agent_state (
    agent_id VARCHAR(50) PRIMARY KEY,
    status VARCHAR(20) DEFAULT 'idle',
    current_task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
    last_heartbeat TIMESTAMPTZ DEFAULT NOW(),
    total_tokens BIGINT DEFAULT 0,
    total_cost DECIMAL(10,4) DEFAULT 0,
    tasks_completed INTEGER DEFAULT 0,
    metadata JSONB
);

CREATE TABLE agent_messages (
    id BIGSERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ DEFAULT NOW(),
    from_agent VARCHAR(50) NOT NULL,
    to_agent VARCHAR(50) NOT NULL,
    message_type VARCHAR(30) NOT NULL,
    content TEXT NOT NULL,
    task_id UUID REFERENCES tasks(id) ON DELETE SET NULL,
    request_id UUID REFERENCES requests(id) ON DELETE SET NULL,
    metadata JSONB
);

-- ── Agent Context Memory ───────────────────────────────────────────────────
CREATE TABLE agent_context (
    id          BIGSERIAL PRIMARY KEY,
    agent_id    VARCHAR(50) NOT NULL,
    request_id  UUID NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    role        VARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant')),
    content     TEXT NOT NULL,
    seq         INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ── LinkedIn Posts ─────────────────────────────────────────────────────────
CREATE TABLE linkedin_posts (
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

CREATE UNIQUE INDEX idx_agent_context_seq ON agent_context(agent_id, request_id, seq);
CREATE INDEX idx_agent_context_lookup ON agent_context(agent_id, request_id);
CREATE INDEX idx_linkedin_posts_request ON linkedin_posts(request_id);
CREATE INDEX idx_linkedin_posts_status ON linkedin_posts(status);

CREATE INDEX idx_activity_log_agent ON activity_log(agent_id);
CREATE INDEX idx_activity_log_timestamp ON activity_log(timestamp DESC);
CREATE INDEX idx_activity_log_request ON activity_log(request_id);
CREATE INDEX idx_tasks_request ON tasks(request_id);
CREATE INDEX idx_tasks_agent ON tasks(agent_id);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE INDEX idx_requests_status ON requests(status);
CREATE INDEX idx_agent_messages_timestamp ON agent_messages(timestamp DESC);
CREATE INDEX idx_agent_messages_task ON agent_messages(task_id);

INSERT INTO agent_state (agent_id, status) VALUES
    ('lead', 'idle'),
    ('backend', 'idle'),
    ('frontend', 'idle'),
    ('qa', 'idle'),
    ('content', 'idle'),
    ('scheduler', 'idle');
