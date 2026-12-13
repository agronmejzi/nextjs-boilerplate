-- Requirement 46: director's morning report at a configurable local time, one stored copy per reader and day.

ALTER TABLE organizations ADD COLUMN morning_report jsonb NOT NULL DEFAULT '{"enabled": true, "time": "08:00", "roles": ["org_admin", "manager"]}';
ALTER TABLE organizations ADD COLUMN morning_report_sent_on date;

CREATE TABLE morning_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  day         date NOT NULL,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL,
  UNIQUE (org_id, user_id, day)
);
ALTER TABLE morning_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON morning_reports
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Worker: schools with the report on that have not sent today's yet (the send time is checked in the campus time zone).
CREATE FUNCTION orgs_due_morning_report(p_day date) RETURNS TABLE (id uuid, settings jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id, o.morning_report FROM organizations o WHERE o.status = 'active' AND o.suspended_at IS NULL
        AND (o.morning_report->>'enabled')::boolean AND (o.morning_report_sent_on IS NULL OR o.morning_report_sent_on < p_day) $$;
