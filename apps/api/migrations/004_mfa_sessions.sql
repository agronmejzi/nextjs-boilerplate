-- 004_mfa_sessions: TOTP multi-factor authentication for privileged accounts and
-- session management (engineering guidance: MFA, session revocation).

ALTER TABLE users ADD COLUMN mfa_secret_enc text;          -- AES-256-GCM encrypted base32 secret
ALTER TABLE users ADD COLUMN mfa_pending_secret_enc text;  -- during enrollment, before activation
ALTER TABLE users ADD COLUMN mfa_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN mfa_last_step bigint;         -- replay protection: last accepted 30 s step

ALTER TABLE auth_sessions ADD COLUMN mfa_pending boolean NOT NULL DEFAULT false;
ALTER TABLE auth_sessions ADD COLUMN user_agent text;
ALTER TABLE auth_sessions ADD COLUMN last_seen_at timestamptz;

-- Require MFA for administrators and finance staff. On by default for every new institution.
ALTER TABLE organizations ADD COLUMN require_mfa_privileged boolean NOT NULL DEFAULT true;
