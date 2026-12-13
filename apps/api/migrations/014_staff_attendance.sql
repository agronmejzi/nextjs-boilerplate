-- 014_staff_attendance: shift check-in, breaks, exits, errands, checkout and overtime decisions (requirement 29).

ALTER TABLE staff_profiles
  ADD COLUMN tracks_shifts boolean NOT NULL DEFAULT false,
  -- Planned shift per ISO weekday, local campus time: {"1": {"start": "08:00", "end": "16:00"}}.
  ADD COLUMN shift_times jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN late_grace_minutes int NOT NULL DEFAULT 5 CHECK (late_grace_minutes BETWEEN 0 AND 120),
  -- First day attendance is expected; earlier days are never reported as absences.
  ADD COLUMN shifts_from date;

-- Append-only. A wrong entry is voided by a new row that points to it.
CREATE TABLE staff_shift_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  kind            text NOT NULL CHECK (kind IN ('check_in','break_start','break_end','exit_personal','exit_errand','return','check_out','void')),
  occurred_at     timestamptz NOT NULL,
  -- Local campus date the event belongs to.
  work_date       date NOT NULL,
  recorded_at     timestamptz NOT NULL,
  source          text NOT NULL CHECK (source IN ('self','manual')),
  recorded_by     uuid NOT NULL REFERENCES users(id),
  note            text,
  voids_event_id  uuid REFERENCES staff_shift_events(id),
  idempotency_key text,
  UNIQUE (org_id, id),
  CHECK ((kind = 'void') = (voids_event_id IS NOT NULL)),
  CHECK (source = 'self' OR note IS NOT NULL)
);
CREATE UNIQUE INDEX staff_shift_events_idem ON staff_shift_events (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX staff_shift_events_one_void ON staff_shift_events (voids_event_id) WHERE voids_event_id IS NOT NULL;
CREATE INDEX staff_shift_events_day ON staff_shift_events (org_id, user_id, work_date);

-- One decision per person and day. The minutes are the overtime shown when it was decided.
CREATE TABLE staff_overtime_decisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  work_date   date NOT NULL,
  minutes     int NOT NULL CHECK (minutes > 0),
  approved    boolean NOT NULL,
  note        text,
  decided_by  uuid NOT NULL REFERENCES users(id),
  decided_at  timestamptz NOT NULL,
  UNIQUE (org_id, user_id, work_date),
  CHECK (decided_by <> user_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_shift_events','staff_overtime_decisions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
