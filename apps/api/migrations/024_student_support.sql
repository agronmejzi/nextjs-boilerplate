-- Requirement 38: supportive follow-up flags with evidence, corrections, meetings and outcomes.

ALTER TABLE organizations
  ADD COLUMN support_settings jsonb NOT NULL DEFAULT '{"windowDays":28,"minAbsences":3,"resultDropPoints":15,"minMissing":2,"minLate":3}',
  ADD COLUMN support_scanned_at timestamptz;

CREATE TABLE support_flags (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  student_id       uuid NOT NULL,
  signal           text NOT NULL CHECK (signal IN ('repeated_absences','declining_results','missing_assignments','engagement_change')),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_follow_up','resolved','dismissed','cleared')),
  evidence         jsonb NOT NULL DEFAULT '[]',
  summary          jsonb NOT NULL DEFAULT '{}',
  signal_holds     boolean NOT NULL DEFAULT true,
  assigned_user_id uuid REFERENCES users(id),
  closed_reason    text,
  opened_at        timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  closed_at        timestamptz,
  archived         boolean NOT NULL DEFAULT false,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
-- At most one active flag per student and signal.
CREATE UNIQUE INDEX support_flags_active ON support_flags (org_id, student_id, signal) WHERE status IN ('open','in_follow_up');

CREATE TABLE support_corrections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  student_id  uuid NOT NULL,
  flag_id     uuid,
  record_type text NOT NULL CHECK (record_type IN ('attendance','grade','assessment','submission')),
  record_id   uuid NOT NULL,
  reason      text NOT NULL,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, flag_id) REFERENCES support_flags(org_id, id)
);

CREATE TABLE support_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  flag_id      uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('meeting','note','follow_up')),
  at           timestamptz NOT NULL,
  participants text NOT NULL DEFAULT '',
  summary      text NOT NULL,
  next_step    text NOT NULL DEFAULT '',
  follow_up_on date,
  outcome      text CHECK (outcome IN ('improving','no_change','resolved','referred')),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, flag_id) REFERENCES support_flags(org_id, id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['support_flags','support_corrections','support_notes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Worker: schools whose support scan is older than a day.
CREATE FUNCTION orgs_due_support_scan(p_now timestamptz) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id FROM organizations o WHERE o.status = 'active' AND o.suspended_at IS NULL
        AND (o.support_scanned_at IS NULL OR o.support_scanned_at < p_now - interval '1 day') $$;
