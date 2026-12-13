-- Requirement 43: staff tasks (list and board), objectives, comments, files, recurrence, overdue reminders, weekly reports.

CREATE TABLE objectives (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  title          text NOT NULL,
  description    text NOT NULL DEFAULT '',
  owner_user_id  uuid REFERENCES users(id),
  due_on         date,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','dropped')),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  UNIQUE (org_id, id)
);

CREATE TABLE tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  number            text NOT NULL,
  title             text NOT NULL,
  description       text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done')),
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assignee_user_id  uuid REFERENCES users(id),
  created_by        uuid NOT NULL REFERENCES users(id),
  due_on            date,
  objective_id      uuid,
  recurrence        jsonb,
  -- Recurring tasks: the series id is the first task's id; each completion creates the next one.
  series_id         uuid,
  checklist         jsonb NOT NULL DEFAULT '[]',
  progress          int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  position          double precision NOT NULL DEFAULT 0,
  completed_at      timestamptz,
  reminded_on       date,
  created_at        timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  FOREIGN KEY (org_id, objective_id) REFERENCES objectives(org_id, id)
);
CREATE INDEX tasks_assignee ON tasks (org_id, assignee_user_id, status);
CREATE UNIQUE INDEX tasks_series_open ON tasks (series_id) WHERE status <> 'done' AND series_id IS NOT NULL;

-- Comments and system events (status changes, reassignment): append-only.
CREATE TABLE task_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  task_id     uuid NOT NULL,
  kind        text NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','event')),
  body        text NOT NULL,
  author_id   uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id)
);
CREATE INDEX task_comments_task ON task_comments (org_id, task_id, created_at);

CREATE TABLE task_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  task_id       uuid NOT NULL,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    int NOT NULL,
  storage_key   text NOT NULL,
  uploaded_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL,
  FOREIGN KEY (org_id, task_id) REFERENCES tasks(org_id, id)
);

-- Automatic weekly report snapshots (one per school per ISO week).
CREATE TABLE task_weekly_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  week_start    date NOT NULL,
  data          jsonb NOT NULL,
  created_at    timestamptz NOT NULL,
  UNIQUE (org_id, week_start)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['objectives','tasks','task_comments','task_files','task_weekly_reports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Worker: schools with open overdue tasks not reminded in the last 3 days, or without last week's report.
CREATE FUNCTION orgs_with_overdue_tasks(p_day date) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT DISTINCT t.org_id FROM tasks t JOIN organizations o ON o.id = t.org_id
        WHERE o.status = 'active' AND o.suspended_at IS NULL AND t.status <> 'done' AND t.due_on < p_day
          AND (t.reminded_on IS NULL OR t.reminded_on <= p_day - 3) $$;
CREATE FUNCTION orgs_due_task_report(p_week date) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id FROM organizations o WHERE o.status = 'active' AND o.suspended_at IS NULL
        AND EXISTS (SELECT 1 FROM tasks t WHERE t.org_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM task_weekly_reports r WHERE r.org_id = o.id AND r.week_start = p_week) $$;
