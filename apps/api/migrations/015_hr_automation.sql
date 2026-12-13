-- 015_hr_automation: HR reminders (requirement 31) and employee self-service cases (requirement 32).

CREATE FUNCTION active_org_ids() RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id FROM organizations WHERE suspended_at IS NULL $$;

-- One row per reminder and subject; the dedupe key makes the scan safe to repeat.
CREATE TABLE hr_reminders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  kind            text NOT NULL CHECK (kind IN ('contract_expiring','probation_review','credential_expiring','missing_documents',
                                                'leave_conflict','recurring_lateness','monthly_summary')),
  subject_user_id uuid REFERENCES users(id),
  dedupe_key      text NOT NULL,
  due_on          date,
  -- Plain facts only; never a leave type, reason or medical detail.
  details         jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  created_at      timestamptz NOT NULL,
  closed_by       uuid REFERENCES users(id),
  closed_at       timestamptz,
  UNIQUE (org_id, dedupe_key)
);

-- ---------------------------------------------------------------- self-service (32)
CREATE TABLE hr_cases (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  number           text NOT NULL,
  requester_id     uuid NOT NULL REFERENCES users(id),
  category         text NOT NULL CHECK (category IN ('schedule_change','shift_swap','time_correction','overtime','advance','pay_review',
                                                     'employment_letter','document','equipment','training','concern','resignation')),
  subject          text NOT NULL,
  details          text NOT NULL DEFAULT '',
  related_user_id  uuid REFERENCES users(id),
  related_date     date,
  amount_cents     bigint CHECK (amount_cents IS NULL OR amount_cents > 0),
  sensitive        boolean NOT NULL DEFAULT false,
  owner_user_id    uuid REFERENCES users(id),
  status           text NOT NULL CHECK (status IN ('open','in_progress','waiting_requester','resolved','rejected','withdrawn')),
  resolution       text,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  closed_at        timestamptz,
  UNIQUE (org_id, id),
  UNIQUE (org_id, number)
);
CREATE INDEX hr_cases_requester ON hr_cases (org_id, requester_id);

CREATE TABLE hr_case_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  case_id     uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('created','comment','status','assigned','attachment','counterpart_accepted','counterpart_declined')),
  status      text,
  note        text,
  internal    boolean NOT NULL DEFAULT false,
  actor_id    uuid NOT NULL REFERENCES users(id),
  at          timestamptz NOT NULL,
  FOREIGN KEY (org_id, case_id) REFERENCES hr_cases(org_id, id)
);

CREATE TABLE hr_case_attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  case_id      uuid NOT NULL,
  filename     text NOT NULL,
  content_type text NOT NULL,
  size_bytes   int NOT NULL,
  storage_key  text NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, case_id) REFERENCES hr_cases(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_reminders','hr_cases','hr_case_events','hr_case_attachments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
