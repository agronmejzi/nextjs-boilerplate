-- Requirement 23: configurable missed-start threshold, teacher explanations, review of missed classes.
ALTER TABLE organizations ADD COLUMN missed_start_after_min int NOT NULL DEFAULT 15 CHECK (missed_start_after_min BETWEEN 1 AND 240);
-- Teacher reminders are sent once per class and kind.
ALTER TABLE occurrences ADD COLUMN teacher_reminded_at timestamptz;

CREATE OR REPLACE FUNCTION missed_occurrences(p_now timestamptz) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id, o.org_id FROM occurrences o JOIN organizations org ON org.id = o.org_id
        WHERE o.status = 'scheduled' AND o.missed_alerted_at IS NULL AND org.suspended_at IS NULL
          AND o.starts_at + make_interval(mins => org.missed_start_after_min) < p_now AND o.starts_at > p_now - interval '2 days'
          AND NOT EXISTS (SELECT 1 FROM teaching_sessions ts WHERE ts.occurrence_id = o.id) $$;

-- Append-only: a later explanation adds to the record, it never rewrites an earlier one.
CREATE TABLE teaching_explanations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  occurrence_id  uuid NOT NULL,
  author_user_id uuid NOT NULL REFERENCES users(id),
  body           text NOT NULL CHECK (length(body) BETWEEN 3 AND 2000),
  created_at     timestamptz NOT NULL,
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id)
);
CREATE INDEX teaching_explanations_occ ON teaching_explanations (occurrence_id, created_at);

-- Outcome of a class that was never started. There is no time record and none is invented.
CREATE TABLE missed_class_reviews (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  occurrence_id uuid NOT NULL UNIQUE,
  outcome       text NOT NULL CHECK (outcome IN ('not_taught','excused','makeup_planned','taught_unrecorded')),
  note          text NOT NULL,
  reviewed_by   uuid NOT NULL REFERENCES users(id),
  reviewed_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['teaching_explanations','missed_class_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
