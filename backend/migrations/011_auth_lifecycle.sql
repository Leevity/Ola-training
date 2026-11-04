-- 账号生命周期：首登改密、登录锁定、密码重置、会话来源、邀请、MFA、SSO。
-- must_change_password 已在 009 创建，这里以 IF NOT EXISTS 重复声明，两处独立幂等。
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
-- 可选手机号：配置短信通道后用于密码重置的安全通知。
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS phone TEXT;
CREATE TABLE IF NOT EXISTS password_resets (
 token_hash TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES accounts(id),
 expires_at TIMESTAMPTZ NOT NULL,
 used_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_expiry ON password_resets(expires_at);
CREATE INDEX IF NOT EXISTS password_resets_account ON password_resets(account_id,created_at DESC);
-- 两步登录：密码通过后先发一个短时挑战，验证码通过才建会话。
CREATE TABLE IF NOT EXISTS mfa_challenges (
 token_hash TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES accounts(id),
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mfa_challenges_expiry ON mfa_challenges(expires_at);
CREATE TABLE IF NOT EXISTS totp_secrets (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id),
 secret TEXT NOT NULL,
 confirmed_at TIMESTAMPTZ,
 recovery_hashes JSONB NOT NULL DEFAULT '[]',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sso_configs (
 tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
 issuer TEXT NOT NULL,
 client_id TEXT NOT NULL,
 encrypted_secret TEXT NOT NULL,
 allowed_domains JSONB NOT NULL DEFAULT '[]',
 enabled BOOLEAN NOT NULL DEFAULT FALSE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sso_states (
 state_hash TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 nonce TEXT NOT NULL,
 code_verifier TEXT NOT NULL,
 redirect_to TEXT,
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sso_states_expiry ON sso_states(expires_at);
CREATE TABLE IF NOT EXISTS member_invites (
 token_hash TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL,
 member_id TEXT NOT NULL,
 email TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL,
 accepted_at TIMESTAMPTZ,
 invited_by TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,member_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES members(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS member_invites_expiry ON member_invites(expires_at);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS ip TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
INSERT INTO schema_migrations(version) VALUES(11) ON CONFLICT DO NOTHING;
