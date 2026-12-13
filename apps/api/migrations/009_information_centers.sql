-- 009_information_centers: announcements with acknowledgment/RSVP (14, 15), daily guardian report (17).

ALTER TABLE organizations
  ADD COLUMN daily_report_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN daily_report_time time NOT NULL DEFAULT '19:00';

CREATE TABLE announcements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  campus_id     uuid,
  kind          text NOT NULL CHECK (kind IN ('announcement','event','meeting','training','policy','decision','emergency','trip','contest','sports','cultural','test')),
  audience      text NOT NULL CHECK (audience IN ('teachers','staff','guardians','everyone')),
  title         text NOT NULL,
  body          text NOT NULL,
  starts_at     timestamptz,
  ends_at       timestamptz,
  important     boolean NOT NULL DEFAULT false,
  requires_ack  boolean NOT NULL DEFAULT false,
  rsvp          boolean NOT NULL DEFAULT false,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL,
  cancelled_at  timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at >= starts_at)
);

CREATE TABLE announcement_responses (
  org_id          uuid NOT NULL REFERENCES organizations(id),
  announcement_id uuid NOT NULL,
  user_id         uuid NOT NULL REFERENCES users(id),
  acknowledged_at timestamptz,
  rsvp            text CHECK (rsvp IN ('yes','no','maybe')),
  updated_at      timestamptz NOT NULL,
  PRIMARY KEY (announcement_id, user_id),
  FOREIGN KEY (org_id, announcement_id) REFERENCES announcements(org_id, id)
);

-- One daily report per child and local date.
CREATE TABLE daily_reports (
  org_id      uuid NOT NULL REFERENCES organizations(id),
  student_id  uuid NOT NULL,
  local_date  date NOT NULL,
  created_at  timestamptz NOT NULL,
  PRIMARY KEY (student_id, local_date),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['announcements','announcement_responses','daily_reports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Children with a verified guardian whose campus-local report time has passed today and who had
-- a class or a campus event today. Returns ids and the local date only.
CREATE FUNCTION daily_reports_due(p_now timestamptz) RETURNS TABLE (org_id uuid, student_id uuid, local_date date)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT s.org_id, s.id, (p_now AT TIME ZONE c.timezone)::date
    FROM students s
    JOIN campuses c ON c.id = s.campus_id
    JOIN organizations o ON o.id = s.org_id AND o.suspended_at IS NULL AND o.daily_report_enabled
    WHERE (p_now AT TIME ZONE c.timezone)::time >= o.daily_report_time
      AND EXISTS (SELECT 1 FROM guardian_links g WHERE g.student_id = s.id AND g.status = 'verified')
      AND NOT EXISTS (SELECT 1 FROM daily_reports d WHERE d.student_id = s.id AND d.local_date = (p_now AT TIME ZONE c.timezone)::date)
      AND (
        EXISTS (SELECT 1 FROM enrollments e JOIN occurrences oc ON oc.group_id = e.group_id
                WHERE e.student_id = s.id AND e.status = 'active' AND oc.local_date = (p_now AT TIME ZONE c.timezone)::date)
        OR EXISTS (SELECT 1 FROM campus_presence_events p WHERE p.student_id = s.id
                   AND (p.occurred_at AT TIME ZONE c.timezone)::date = (p_now AT TIME ZONE c.timezone)::date)
      )
  $$;
