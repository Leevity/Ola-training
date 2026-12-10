CREATE TABLE IF NOT EXISTS ai_channels (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 name TEXT NOT NULL,
 base_url TEXT NOT NULL,
 model TEXT NOT NULL,
 encrypted_key TEXT NOT NULL,
 is_default BOOLEAN NOT NULL DEFAULT FALSE,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id)
);

CREATE INDEX IF NOT EXISTS ai_channels_tenant ON ai_channels(tenant_id,is_default DESC,created_at ASC);

CREATE TABLE IF NOT EXISTS ai_scene_routes (
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 scene TEXT NOT NULL CHECK(scene IN ('authoring','question_gen','training_chat','evaluation','assistant_rag')),
 channel_id TEXT,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,scene),
 FOREIGN KEY(tenant_id,channel_id) REFERENCES ai_channels(tenant_id,id) ON DELETE SET NULL
);

INSERT INTO ai_channels(id,tenant_id,name,base_url,model,encrypted_key,is_default,enabled,updated_at)
 SELECT 'default-'||substr(md5(tenant_id),1,16),tenant_id,'默认模型渠道',base_url,model,encrypted_key,TRUE,TRUE,updated_at
 FROM ai_provider_settings
 ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations(version) VALUES(16) ON CONFLICT DO NOTHING;
