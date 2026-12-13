-- 005_invitations: single-use, expiring password setup links for invited users
-- (guardians verified by staff, first administrators of new institutions).
-- Only a SHA-256 hash of the token is stored.

CREATE TABLE password_setup_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  org_id     uuid REFERENCES organizations(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_setup_tokens_user ON password_setup_tokens (user_id);
