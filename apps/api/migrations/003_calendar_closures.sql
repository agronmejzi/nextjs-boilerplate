-- 003_calendar_closures: shared calendar closures (requirement 16), single-occurrence
-- changes and makeup classes (requirement 02, scenario H). History is preserved:
-- cancelled occurrences stay, every move is recorded in occurrence_changes.

CREATE TABLE calendar_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  kind       text NOT NULL CHECK (kind IN ('closure','holiday','event')),
  title      text NOT NULL,
  starts_on  date NOT NULL,
  ends_on    date NOT NULL CHECK (ends_on >= starts_on),
  campus_id  uuid,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

ALTER TABLE occurrences ADD COLUMN cancel_reason text;
ALTER TABLE occurrences ADD COLUMN closure_id uuid;
ALTER TABLE occurrences ADD COLUMN makeup_for uuid;
ALTER TABLE occurrences ADD CONSTRAINT occurrences_closure_fk FOREIGN KEY (org_id, closure_id) REFERENCES calendar_events(org_id, id);
ALTER TABLE occurrences ADD CONSTRAINT occurrences_makeup_fk FOREIGN KEY (org_id, makeup_for) REFERENCES occurrences(org_id, id);
-- Makeup classes may share a date with the series; uniqueness applies to regular dates only.
ALTER TABLE occurrences DROP CONSTRAINT occurrences_series_id_local_date_key;
CREATE UNIQUE INDEX occurrences_series_regular_date ON occurrences (series_id, local_date) WHERE makeup_for IS NULL;

CREATE TABLE occurrence_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  occurrence_id uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('cancelled','rescheduled','makeup_created')),
  before        jsonb,
  after         jsonb,
  reason        text,
  actor_user_id uuid REFERENCES users(id),
  at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calendar_events','occurrence_changes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
