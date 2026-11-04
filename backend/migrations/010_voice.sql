-- tenants.settings 已在 009 创建（P1/P2 共用同一容器）。
CREATE TABLE IF NOT EXISTS voice_provider_settings (
 tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
 tts_base_url TEXT,
 tts_model TEXT,
 tts_voice TEXT,
 tts_format TEXT NOT NULL DEFAULT 'mp3',
 tts_speed REAL NOT NULL DEFAULT 1.0 CHECK(tts_speed BETWEEN 0.5 AND 2.0),
 tts_volume REAL NOT NULL DEFAULT 1.0 CHECK(tts_volume BETWEEN 0 AND 2.0),
 asr_base_url TEXT,
 asr_model TEXT,
 asr_language TEXT NOT NULL DEFAULT 'zh',
 encrypted_key TEXT,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audio_assets (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 kind TEXT NOT NULL CHECK(kind IN ('recording','tts')),
 sha256 TEXT NOT NULL,
 mime TEXT NOT NULL,
 size INTEGER NOT NULL,
 duration_ms INTEGER,
 storage_key TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 expires_at TIMESTAMPTZ,
 UNIQUE(tenant_id,sha256)
);
CREATE INDEX IF NOT EXISTS audio_assets_expiry ON audio_assets(expires_at) WHERE expires_at IS NOT NULL;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'text';
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS ai_persona JSONB;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS auto_score JSONB;
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS speaker TEXT NOT NULL DEFAULT 'learner';
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS audio_asset_id TEXT REFERENCES audio_assets(id);
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS transcript TEXT;
ALTER TABLE training_messages ADD COLUMN IF NOT EXISTS metrics JSONB;
CREATE TABLE IF NOT EXISTS usage_events (
 id BIGSERIAL PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 category TEXT NOT NULL CHECK(category IN ('llm','tts','asr')),
 provider TEXT NOT NULL,
 model TEXT,
 characters INTEGER NOT NULL DEFAULT 0,
 audio_ms INTEGER NOT NULL DEFAULT 0,
 tokens INTEGER NOT NULL DEFAULT 0,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_tenant_month ON usage_events(tenant_id,category,created_at DESC);
CREATE INDEX IF NOT EXISTS training_messages_session ON training_messages(tenant_id,session_id,created_at);
INSERT INTO schema_migrations(version) VALUES(10) ON CONFLICT DO NOTHING;
