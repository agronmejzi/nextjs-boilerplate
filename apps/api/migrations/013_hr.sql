-- 013_hr: staff records, leave requests and balances, substitutions
-- (requirements 25, 26, 27, 28; acceptance scenarios C and D).

-- ---------------------------------------------------------------- HR records (25)
CREATE TABLE staff_profiles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  staff_type       text NOT NULL CHECK (staff_type IN ('teacher','administrator','finance','technical','other')),
  department       text,
  job_title        text,
  manager_user_id  uuid REFERENCES users(id),
  campus_id        uuid,
  employment_start date,
  employment_end   date,
  contract_type    text CHECK (contract_type IN ('permanent','fixed_term','part_time','contractor')),
  contract_end     date,
  probation_end    date,
  -- Contracted minutes per ISO weekday (1 = Monday). Leave in days and hours follows this schedule.
  work_schedule    jsonb NOT NULL DEFAULT '{"1":480,"2":480,"3":480,"4":480,"5":480}',
  -- Length of one leave "day" for this person, in minutes.
  day_minutes      int NOT NULL DEFAULT 480 CHECK (day_minutes > 0),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, user_id),
  CHECK (manager_user_id IS NULL OR manager_user_id <> user_id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

-- Credentials, evaluations, promotions, pay changes, contracts and restricted disciplinary notes.
CREATE TABLE staff_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('credential','evaluation','promotion','pay_change','contract','disciplinary','other')),
  title       text NOT NULL,
  details     text NOT NULL DEFAULT '',
  effective_on date,
  valid_until date,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  UNIQUE (org_id, id)
);
CREATE INDEX staff_records_user ON staff_records (org_id, user_id);

-- Programs a teacher is qualified to teach (substitution ranking, requirement 28).
CREATE TABLE teacher_qualifications (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  teacher_id uuid NOT NULL,
  program_id uuid NOT NULL,
  PRIMARY KEY (org_id, teacher_id, program_id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id)
);

-- ---------------------------------------------------------------- leave (26, 27)
CREATE TABLE leave_types (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  code               text NOT NULL CHECK (code ~ '^[a-z_]{2,40}$'),
  name_sq            text NOT NULL,
  name_en            text NOT NULL,
  paid               boolean NOT NULL DEFAULT true,
  -- Tracked types have a ledger balance; requests cannot exceed what is available.
  tracked            boolean NOT NULL DEFAULT false,
  -- Medical details are visible only with hr.medical and never shown in shared calendars or messages.
  medical            boolean NOT NULL DEFAULT false,
  requires_document  boolean NOT NULL DEFAULT false,
  allow_hours        boolean NOT NULL DEFAULT false,
  approval_levels    int NOT NULL DEFAULT 1 CHECK (approval_levels BETWEEN 1 AND 2),
  annual_days        numeric(5,2),
  carryover_max_days numeric(5,2),
  active             boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, id),
  UNIQUE (org_id, code)
);

CREATE TABLE leave_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  number            text NOT NULL,
  user_id           uuid NOT NULL REFERENCES users(id),
  leave_type_id     uuid NOT NULL,
  start_date        date NOT NULL,
  end_date          date NOT NULL CHECK (end_date >= start_date),
  start_time        time,
  end_time          time,
  minutes           int NOT NULL CHECK (minutes > 0),
  reason            text,
  status            text NOT NULL CHECK (status IN ('pending','info_requested','approved','declined','withdrawn','cancelled')),
  level             int NOT NULL DEFAULT 1,
  -- Set when a manager escalates; the request then needs an HR decision.
  escalated         boolean NOT NULL DEFAULT false,
  suggested_start   date,
  suggested_end     date,
  decided_by        uuid REFERENCES users(id),
  decided_at        timestamptz,
  decision_note     text,
  created_at        timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  CHECK ((start_time IS NULL) = (end_time IS NULL)),
  CHECK (start_time IS NULL OR (start_date = end_date AND end_time > start_time)),
  FOREIGN KEY (org_id, leave_type_id) REFERENCES leave_types(org_id, id)
);
CREATE INDEX leave_requests_user ON leave_requests (org_id, user_id, start_date);

-- Every step of a request: submitted, approved (per level), declined, info requested/answered, dates suggested,
-- escalated, withdrawn, cancelled. Append-only.
CREATE TABLE leave_request_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  request_id   uuid NOT NULL,
  action       text NOT NULL,
  level        int,
  note         text,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  at           timestamptz NOT NULL,
  FOREIGN KEY (org_id, request_id) REFERENCES leave_requests(org_id, id)
);

CREATE TABLE leave_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  request_id   uuid NOT NULL,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  size_bytes   int NOT NULL,
  storage_key  text NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  uploaded_at  timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, request_id) REFERENCES leave_requests(org_id, id)
);

-- Balance ledger in minutes. Append-only: a cancellation posts a reversal, never deletes.
-- One "used" and at most one "reversal" row per request, so retries cannot deduct twice.
CREATE TABLE leave_ledger (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  user_id       uuid NOT NULL REFERENCES users(id),
  leave_type_id uuid NOT NULL,
  year          int NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('entitlement','carryover','adjustment','used','reversal','expiry')),
  minutes       int NOT NULL,
  request_id    uuid,
  note          text,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL,
  FOREIGN KEY (org_id, leave_type_id) REFERENCES leave_types(org_id, id),
  FOREIGN KEY (org_id, request_id) REFERENCES leave_requests(org_id, id)
);
CREATE UNIQUE INDEX leave_ledger_once ON leave_ledger (request_id, kind) WHERE request_id IS NOT NULL;
CREATE INDEX leave_ledger_balance ON leave_ledger (org_id, user_id, leave_type_id, year);

-- Approval delegation while a manager is away (requirement 26).
CREATE TABLE leave_delegations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  from_user_id uuid NOT NULL REFERENCES users(id),
  to_user_id  uuid NOT NULL REFERENCES users(id),
  starts_on   date NOT NULL,
  ends_on     date NOT NULL CHECK (ends_on >= starts_on),
  created_at  timestamptz NOT NULL,
  CHECK (from_user_id <> to_user_id),
  UNIQUE (org_id, id)
);

-- ---------------------------------------------------------------- substitution (28)
CREATE TABLE substitutions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id),
  occurrence_id         uuid NOT NULL,
  original_teacher_id   uuid NOT NULL,
  leave_request_id      uuid,
  status                text NOT NULL CHECK (status IN ('open','proposed','confirmed','declined','uncovered','makeup','withdrawn')),
  substitute_teacher_id uuid,
  proposed_by           uuid REFERENCES users(id),
  proposed_at           timestamptz,
  responded_at          timestamptz,
  note                  text,
  created_at            timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id),
  FOREIGN KEY (org_id, original_teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, substitute_teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, leave_request_id) REFERENCES leave_requests(org_id, id)
);
-- One live substitution case per class.
CREATE UNIQUE INDEX substitutions_one_live ON substitutions (occurrence_id) WHERE status NOT IN ('declined','withdrawn');

ALTER TABLE occurrences ADD COLUMN original_teacher_id uuid;
ALTER TABLE occurrence_changes DROP CONSTRAINT occurrence_changes_kind_check;
ALTER TABLE occurrence_changes ADD CONSTRAINT occurrence_changes_kind_check
  CHECK (kind IN ('cancelled','rescheduled','makeup_created','teacher_changed'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_profiles','staff_records','teacher_qualifications','leave_types','leave_requests','leave_request_events',
                           'leave_documents','leave_ledger','leave_delegations','substitutions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
