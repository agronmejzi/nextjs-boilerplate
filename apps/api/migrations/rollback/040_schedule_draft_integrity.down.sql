-- Rollback of 040_schedule_draft_integrity. Drafts keep working without stale detection, review or idempotency.
BEGIN;
DROP INDEX IF EXISTS schedule_drafts_idempotency;
ALTER TABLE schedule_drafts DROP COLUMN IF EXISTS input_hash, DROP COLUMN IF EXISTS input_parts, DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS reviewed_at, DROP COLUMN IF EXISTS reviewed_hash;
DELETE FROM schema_migrations WHERE name = '040_schedule_draft_integrity.sql';
COMMIT;
