ALTER TABLE courses ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';
CREATE TABLE IF NOT EXISTS generation_runs (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('course_outline','classroom','task','operation','report')),
 actor_id TEXT NOT NULL,
 course_id TEXT,
 request_key TEXT NOT NULL,
 input_hash TEXT NOT NULL,
 input JSONB NOT NULL,
 state TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,
 checkpoint JSONB NOT NULL DEFAULT '{}',
 lease_token TEXT,
 lease_until TIMESTAMPTZ,
 error TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,request_key)
);
CREATE INDEX IF NOT EXISTS generation_runs_queue ON generation_runs(state,created_at);
CREATE TABLE IF NOT EXISTS generation_events (
 id BIGSERIAL PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 state TEXT NOT NULL,
 detail TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS course_scene_answers (
 tenant_id TEXT NOT NULL,
 course_id TEXT NOT NULL,
 course_version INTEGER NOT NULL,
 scene_id TEXT NOT NULL,
 answers JSONB NOT NULL DEFAULT '[]',
 points JSONB NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,course_id,course_version,scene_id)
);
INSERT INTO generation_runs(id,tenant_id,kind,actor_id,course_id,request_key,input_hash,input,state,checkpoint,created_at,updated_at)
 SELECT id,tenant_id,'classroom',actor_id,course_id,request_key,input_hash,input,state,checkpoint,created_at,updated_at FROM authoring_jobs
 ON CONFLICT DO NOTHING;
INSERT INTO generation_events(tenant_id,run_id,state,detail,created_at)
 SELECT tenant_id,job_id,state,detail,created_at FROM authoring_events
 WHERE EXISTS (SELECT 1 FROM generation_runs g WHERE g.tenant_id=authoring_events.tenant_id AND g.id=authoring_events.job_id);
INSERT INTO schema_migrations(version) VALUES(14) ON CONFLICT DO NOTHING;
INSERT INTO schema_migrations(version) VALUES(15) ON CONFLICT DO NOTHING;
