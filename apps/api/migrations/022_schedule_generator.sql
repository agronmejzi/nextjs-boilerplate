-- Requirement 36: inputs for the timetable generator and saved drafts.
ALTER TABLE organizations
  ADD COLUMN schedule_days int[] NOT NULL DEFAULT '{1,2,3,4,5,6}',
  ADD COLUMN schedule_day_start time NOT NULL DEFAULT '08:00',
  ADD COLUMN schedule_day_end time NOT NULL DEFAULT '21:00',
  ADD COLUMN travel_minutes int NOT NULL DEFAULT 30 CHECK (travel_minutes BETWEEN 0 AND 240);
ALTER TABLE rooms ADD COLUMN equipment text[] NOT NULL DEFAULT '{}';
ALTER TABLE teachers
  ADD COLUMN availability jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN max_weekly_minutes int CHECK (max_weekly_minutes > 0),
  ADD COLUMN avoid_weekdays int[] NOT NULL DEFAULT '{}';
ALTER TABLE groups
  ADD COLUMN sessions_per_week int NOT NULL DEFAULT 1 CHECK (sessions_per_week BETWEEN 1 AND 6),
  ADD COLUMN session_minutes int NOT NULL DEFAULT 120 CHECK (session_minutes BETWEEN 30 AND 360),
  ADD COLUMN required_equipment text[] NOT NULL DEFAULT '{}',
  ADD COLUMN preferred_windows jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN default_teacher_id uuid,
  ADD FOREIGN KEY (org_id, default_teacher_id) REFERENCES teachers(org_id, id);

CREATE TABLE schedule_drafts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  name           text NOT NULL,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','discarded')),
  group_ids      uuid[] NOT NULL,
  effective_from date NOT NULL,
  effective_to   date NOT NULL,
  placements     jsonb NOT NULL,
  unscheduled    jsonb NOT NULL,
  skipped        jsonb NOT NULL DEFAULT '[]',
  stats          jsonb NOT NULL,
  edits          int NOT NULL DEFAULT 0,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL,
  published_by   uuid REFERENCES users(id),
  published_at   timestamptz
);
ALTER TABLE schedule_drafts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON schedule_drafts
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
