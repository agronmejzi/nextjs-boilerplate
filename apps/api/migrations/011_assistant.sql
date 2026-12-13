-- 011_assistant: log of questions to the read-only assistant (requirement 11).
-- Each row keeps the scoped queries that ran and their results, so an answer can be checked and exported later.
CREATE TABLE assistant_queries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  question    text NOT NULL,
  provider    text NOT NULL CHECK (provider IN ('rules','claude')),
  answer      text NOT NULL,
  results     jsonb NOT NULL DEFAULT '[]',
  created_at  timestamptz NOT NULL,
  UNIQUE (org_id, id)
);
CREATE INDEX assistant_queries_user ON assistant_queries (org_id, user_id, created_at DESC);

ALTER TABLE assistant_queries ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assistant_queries
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
