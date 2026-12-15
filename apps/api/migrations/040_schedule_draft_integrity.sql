-- 040_schedule_draft_integrity (DEF-13, DEF-14): drafts remember what they were generated from, must be reviewed
-- before publication, and a retried or double-clicked generation returns the same draft. Additive.
ALTER TABLE schedule_drafts
  ADD COLUMN input_hash      text,
  ADD COLUMN input_parts     jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN idempotency_key text,
  ADD COLUMN reviewed_by     uuid REFERENCES users(id),
  ADD COLUMN reviewed_at     timestamptz,
  ADD COLUMN reviewed_hash   text;
CREATE UNIQUE INDEX schedule_drafts_idempotency ON schedule_drafts (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
