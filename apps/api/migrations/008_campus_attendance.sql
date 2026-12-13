-- 008_campus_attendance: campus presence through device adapters (RFID, NFC, QR, access systems) and
-- manual entry, kept separate from classroom attendance (requirement 13).

ALTER TABLE organizations
  ADD COLUMN campus_grace_minutes int NOT NULL DEFAULT 20 CHECK (campus_grace_minutes BETWEEN 5 AND 240),
  ADD COLUMN campus_closing_time time NOT NULL DEFAULT '22:00',
  ADD COLUMN duplicate_scan_seconds int NOT NULL DEFAULT 120 CHECK (duplicate_scan_seconds BETWEEN 0 AND 3600);

CREATE TABLE access_devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  campus_id      uuid NOT NULL,
  name           text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('qr','rfid','nfc','access_system')),
  direction_mode text NOT NULL CHECK (direction_mode IN ('entry','exit','both')),
  secret_hash    text NOT NULL,
  active         boolean NOT NULL DEFAULT true,
  last_seen_at   timestamptz,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

-- Card UIDs and QR tokens are stored only as hashes.
CREATE TABLE student_credentials (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  student_id      uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('qr','rfid','nfc')),
  credential_hash text NOT NULL,
  label           text NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE UNIQUE INDEX student_credentials_active ON student_credentials (org_id, kind, credential_hash) WHERE active;

-- Append-only. Corrections are new rows that void an earlier one.
CREATE TABLE campus_presence_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  campus_id        uuid NOT NULL,
  student_id       uuid NOT NULL,
  direction        text NOT NULL CHECK (direction IN ('entry','exit','void')),
  source           text NOT NULL CHECK (source IN ('qr','rfid','nfc','access_system','manual')),
  device_id        uuid,
  device_event_id  text,
  actor_user_id    uuid REFERENCES users(id),
  occurred_at      timestamptz NOT NULL,
  received_at      timestamptz NOT NULL,
  duplicate_of     uuid REFERENCES campus_presence_events(id),
  voids_event_id   uuid REFERENCES campus_presence_events(id),
  note             text,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, device_id) REFERENCES access_devices(org_id, id)
);
-- A device that re-sends the same event after a lost connection changes nothing.
CREATE UNIQUE INDEX campus_presence_device_event ON campus_presence_events (org_id, device_id, device_event_id) WHERE device_event_id IS NOT NULL;
CREATE UNIQUE INDEX campus_presence_one_void ON campus_presence_events (voids_event_id) WHERE voids_event_id IS NOT NULL;
CREATE INDEX campus_presence_student_time ON campus_presence_events (org_id, student_id, occurred_at);

-- "Entered campus but not confirmed in class" alerts, once per class and student.
CREATE TABLE campus_unconfirmed_alerts (
  org_id        uuid NOT NULL REFERENCES organizations(id),
  occurrence_id uuid NOT NULL,
  student_id    uuid NOT NULL,
  entry_event_id uuid NOT NULL REFERENCES campus_presence_events(id),
  created_at    timestamptz NOT NULL,
  PRIMARY KEY (occurrence_id, student_id),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['access_devices','student_credentials','campus_presence_events','campus_unconfirmed_alerts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Device requests carry only the device id and secret; the tenant comes from here.
CREATE FUNCTION device_org(p_id uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT d.org_id FROM access_devices d JOIN organizations o ON o.id = d.org_id
        WHERE d.id = p_id AND d.active AND o.suspended_at IS NULL $$;

-- Students who entered the class's campus before (or shortly after) it started, have not left,
-- and have no present/late confirmation once the grace period is over.
CREATE FUNCTION unconfirmed_after_entry(p_now timestamptz)
  RETURNS TABLE (org_id uuid, occurrence_id uuid, student_id uuid, entry_event_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT o.org_id, o.id, e.student_id, entry.id
    FROM occurrences o
    JOIN organizations org ON org.id = o.org_id AND org.suspended_at IS NULL
    JOIN groups g ON g.id = o.group_id
    JOIN enrollments e ON e.group_id = o.group_id AND e.status = 'active' AND e.start_date <= o.local_date
                       AND (e.end_date IS NULL OR e.end_date >= o.local_date)
    JOIN LATERAL (
      SELECT p.id, p.occurred_at FROM campus_presence_events p
      WHERE p.org_id = o.org_id AND p.student_id = e.student_id AND p.campus_id = g.campus_id AND p.direction = 'entry'
        AND p.duplicate_of IS NULL
        AND NOT EXISTS (SELECT 1 FROM campus_presence_events v WHERE v.voids_event_id = p.id)
        AND p.occurred_at BETWEEN o.starts_at - interval '3 hours' AND o.starts_at + make_interval(mins => org.campus_grace_minutes)
      ORDER BY p.occurred_at DESC LIMIT 1
    ) entry ON true
    WHERE o.status <> 'cancelled'
      AND o.starts_at + make_interval(mins => org.campus_grace_minutes) < p_now
      AND o.starts_at > p_now - interval '6 hours'
      AND NOT EXISTS (
        SELECT 1 FROM campus_presence_events x
        WHERE x.org_id = o.org_id AND x.student_id = e.student_id AND x.direction = 'exit' AND x.duplicate_of IS NULL
          AND NOT EXISTS (SELECT 1 FROM campus_presence_events v WHERE v.voids_event_id = x.id)
          AND x.occurred_at > entry.occurred_at AND x.occurred_at <= o.starts_at + make_interval(mins => org.campus_grace_minutes))
      AND NOT EXISTS (SELECT 1 FROM attendance_records a WHERE a.occurrence_id = o.id AND a.student_id = e.student_id AND a.status IN ('present','late'))
      AND NOT EXISTS (SELECT 1 FROM campus_unconfirmed_alerts u WHERE u.occurrence_id = o.id AND u.student_id = e.student_id)
  $$;
