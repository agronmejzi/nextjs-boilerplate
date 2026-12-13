-- 001_foundation: tenancy, identity, students, scheduling, teaching, finance,
-- notifications and audit for the first end-to-end workflow.
--
-- Runs as the owner role. The application connects as edu_app, which is
-- subject to row-level security on every tenant-owned table. Composite
-- foreign keys (org_id, x_id) make cross-tenant references impossible even if
-- a service bug passed a foreign ID.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- tenancy
CREATE TABLE organizations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,40}$'),
  name          text NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[A-Z]{2,6}$'),
  template      text NOT NULL DEFAULT 'professional_academy',
  default_locale text NOT NULL DEFAULT 'sq',
  currency      char(3) NOT NULL DEFAULT 'EUR',
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  -- Teaching-session policy (requirements 19 and 23), in minutes.
  start_window_before_min    int NOT NULL DEFAULT 30,
  late_start_threshold_min   int NOT NULL DEFAULT 10,
  early_finish_threshold_min int NOT NULL DEFAULT 10,
  overtime_threshold_min     int NOT NULL DEFAULT 15,
  forgotten_stop_after_min   int NOT NULL DEFAULT 30,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campuses (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES organizations(id),
  name      text NOT NULL,
  timezone  text NOT NULL DEFAULT 'Europe/Belgrade',
  UNIQUE (org_id, id)
);

-- Users are global identities (one person can belong to several schools).
-- Everything they can see is decided by memberships.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text,
  full_name     text NOT NULL,
  phone         text,
  locale        text NOT NULL DEFAULT 'sq',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

CREATE TABLE auth_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  token_hash  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);

CREATE TABLE memberships (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES organizations(id),
  user_id   uuid NOT NULL REFERENCES users(id),
  role      text NOT NULL CHECK (role IN ('org_admin','manager','teacher','finance','guardian','student')),
  campus_id uuid,
  status    text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id, role),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

CREATE TABLE org_counters (
  org_id uuid NOT NULL REFERENCES organizations(id),
  key    text NOT NULL,
  value  bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, key)
);

-- ---------------------------------------------------------------- people
CREATE TABLE students (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  campus_id      uuid NOT NULL,
  student_number text NOT NULL,
  first_name     text NOT NULL,
  last_name      text NOT NULL,
  date_of_birth  date NOT NULL,
  email          text,
  phone          text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','withdrawn','graduated')),
  user_id        uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, student_number),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);
CREATE INDEX students_dup_lookup ON students (org_id, lower(last_name), date_of_birth);

CREATE TABLE guardian_links (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  student_id       uuid NOT NULL,
  guardian_user_id uuid NOT NULL REFERENCES users(id),
  relationship     text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','revoked')),
  is_payer         boolean NOT NULL DEFAULT false,
  receives_alerts  boolean NOT NULL DEFAULT true,
  verified_at      timestamptz,
  verified_by      uuid REFERENCES users(id),
  verification_method text,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE UNIQUE INDEX guardian_links_active ON guardian_links (student_id, guardian_user_id) WHERE status <> 'revoked';

CREATE TABLE teachers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  user_id      uuid NOT NULL REFERENCES users(id),
  display_name text NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, user_id)
);

-- ---------------------------------------------------------------- academics
CREATE TABLE rooms (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    uuid NOT NULL REFERENCES organizations(id),
  campus_id uuid NOT NULL,
  name      text NOT NULL,
  capacity  int NOT NULL CHECK (capacity > 0),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

CREATE TABLE programs (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id  uuid NOT NULL REFERENCES organizations(id),
  code    text NOT NULL,
  name    text NOT NULL,
  UNIQUE (org_id, code),
  UNIQUE (org_id, id)
);

CREATE TABLE groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  program_id uuid NOT NULL,
  campus_id  uuid NOT NULL,
  name       text NOT NULL,
  capacity   int NOT NULL CHECK (capacity > 0),
  fee_cents  bigint NOT NULL CHECK (fee_cents >= 0),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

CREATE TABLE enrollments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  student_id  uuid NOT NULL,
  group_id    uuid NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn','completed')),
  start_date  date NOT NULL,
  end_date    date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id)
);
CREATE UNIQUE INDEX enrollments_one_active ON enrollments (student_id, group_id) WHERE status = 'active';

-- ---------------------------------------------------------------- scheduling
CREATE TABLE schedule_series (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  group_id       uuid NOT NULL,
  teacher_id     uuid NOT NULL,
  room_id        uuid NOT NULL,
  weekday        int NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_time     time NOT NULL,
  end_time       time NOT NULL CHECK (end_time > start_time),
  planned_break_minutes int NOT NULL DEFAULT 0,
  timezone       text NOT NULL,
  effective_from date NOT NULL,
  effective_to   date NOT NULL CHECK (effective_to >= effective_from),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, room_id) REFERENCES rooms(org_id, id)
);

CREATE TABLE occurrences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  series_id   uuid NOT NULL,
  group_id    uuid NOT NULL,
  teacher_id  uuid NOT NULL,
  room_id     uuid NOT NULL,
  local_date  date NOT NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL CHECK (ends_at > starts_at),
  planned_break_minutes int NOT NULL DEFAULT 0,
  status      text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled','completed')),
  UNIQUE (org_id, id),
  UNIQUE (series_id, local_date),
  FOREIGN KEY (org_id, series_id) REFERENCES schedule_series(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, room_id) REFERENCES rooms(org_id, id),
  -- Last line of defence against double booking (services check first and explain).
  CONSTRAINT occurrences_room_no_overlap EXCLUDE USING gist
    (room_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status <> 'cancelled'),
  CONSTRAINT occurrences_teacher_no_overlap EXCLUDE USING gist
    (teacher_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status <> 'cancelled')
);
CREATE INDEX occurrences_teacher_day ON occurrences (org_id, teacher_id, local_date);

-- ---------------------------------------------------------------- teaching delivery
CREATE TABLE teaching_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  occurrence_id   uuid NOT NULL,
  teacher_id      uuid NOT NULL,
  state           text NOT NULL CHECK (state IN ('in_progress','paused','ended')),
  started_at      timestamptz NOT NULL,
  ended_at        timestamptz,
  active_seconds  int NOT NULL DEFAULT 0,
  paused_seconds  int NOT NULL DEFAULT 0,
  planned_minutes int NOT NULL,
  payable_minutes int,
  exceptions      text[] NOT NULL DEFAULT '{}',
  manual_exception_reason text,
  approval_status text NOT NULL DEFAULT 'not_ready'
                  CHECK (approval_status IN ('not_ready','pending','needs_review','approved','rejected')),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  approval_note   text,
  UNIQUE (org_id, id),
  UNIQUE (occurrence_id),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id)
);
-- A teacher can have at most one open (in progress or paused) session.
CREATE UNIQUE INDEX teaching_sessions_one_open ON teaching_sessions (teacher_id) WHERE state <> 'ended';

CREATE TABLE teaching_session_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  session_id      uuid NOT NULL,
  type            text NOT NULL CHECK (type IN ('start','pause','resume','end')),
  at              timestamptz NOT NULL,
  actor_user_id   uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  UNIQUE (org_id, idempotency_key),
  FOREIGN KEY (org_id, session_id) REFERENCES teaching_sessions(org_id, id)
);

CREATE TABLE attendance_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  occurrence_id uuid NOT NULL,
  student_id    uuid NOT NULL,
  status        text NOT NULL CHECK (status IN ('present','late','absent')),
  source        text NOT NULL DEFAULT 'teacher_manual',
  confirmed_by  uuid NOT NULL REFERENCES users(id),
  confirmed_at  timestamptz NOT NULL,
  UNIQUE (occurrence_id, student_id),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

-- Per-child event timeline shown to guardians. source_key makes every event
-- idempotent: retries never create a second row.
CREATE TABLE timeline_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  student_id   uuid NOT NULL,
  type         text NOT NULL,
  occurrence_id uuid,
  occurred_at  timestamptz NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  verification text NOT NULL CHECK (verification IN ('class_session','verified_teacher')),
  source_key   text NOT NULL,
  UNIQUE (org_id, source_key),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE INDEX timeline_by_student ON timeline_events (org_id, student_id, occurred_at DESC);

-- ---------------------------------------------------------------- compensation
CREATE TABLE rate_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  teacher_id     uuid NOT NULL,
  group_id       uuid,
  basis          text NOT NULL CHECK (basis IN ('per_60_min','per_45_min','per_session')),
  rate_cents     bigint NOT NULL CHECK (rate_cents > 0),
  effective_from date NOT NULL,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id)
);

-- Gross earning fixed at approval time. Immutable: rate changes never alter it.
CREATE TABLE teaching_earnings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  teaching_session_id uuid NOT NULL UNIQUE,
  teacher_id          uuid NOT NULL,
  rate_version_id     uuid NOT NULL,
  payable_minutes     int NOT NULL,
  basis               text NOT NULL,
  rate_cents          bigint NOT NULL,
  amount_cents        bigint NOT NULL,
  approved_at         timestamptz NOT NULL,
  FOREIGN KEY (org_id, teaching_session_id) REFERENCES teaching_sessions(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, rate_version_id) REFERENCES rate_versions(org_id, id)
);

-- ---------------------------------------------------------------- student finance
CREATE TABLE invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  number        text NOT NULL,
  student_id    uuid NOT NULL,
  enrollment_id uuid,
  description   text NOT NULL,
  issue_date    date NOT NULL,
  due_date      date NOT NULL,
  total_cents   bigint NOT NULL CHECK (total_cents >= 0),
  currency      char(3) NOT NULL DEFAULT 'EUR',
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, enrollment_id) REFERENCES enrollments(org_id, id)
);

CREATE TABLE invoice_installments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  invoice_id   uuid NOT NULL,
  seq          int NOT NULL,
  due_date     date NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  UNIQUE (invoice_id, seq),
  FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id)
);

CREATE TABLE payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  student_id      uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('payment','reversal')),
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  method          text NOT NULL CHECK (method IN ('cash','bank_transfer','card_sandbox')),
  received_on     date NOT NULL,
  reference       text,
  reversal_of     uuid,
  reason          text,
  provider_event_id text,
  idempotency_key text NOT NULL,
  recorded_by     uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, idempotency_key),
  UNIQUE (org_id, provider_event_id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, reversal_of) REFERENCES payments(org_id, id),
  CHECK ((kind = 'reversal') = (reversal_of IS NOT NULL))
);

-- Signed allocations: payments positive, reversals negative.
CREATE TABLE payment_allocations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  payment_id   uuid NOT NULL,
  invoice_id   uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id)
);

-- ---------------------------------------------------------------- outbox, notifications, audit
CREATE TABLE outbox (
  id           bigserial PRIMARY KEY,
  org_id       uuid NOT NULL REFERENCES organizations(id),
  event_type   text NOT NULL,
  payload      jsonb NOT NULL,
  dedupe_key   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempts     int NOT NULL DEFAULT 0,
  last_error   text,
  UNIQUE (org_id, dedupe_key)
);
CREATE INDEX outbox_pending ON outbox (id) WHERE processed_at IS NULL;

CREATE TABLE notifications (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  student_id        uuid,
  channel           text NOT NULL CHECK (channel IN ('in_app','email','whatsapp')),
  event_type        text NOT NULL,
  event_key         text NOT NULL,
  locale            text NOT NULL,
  subject           text NOT NULL,
  body              text NOT NULL,
  status            text NOT NULL CHECK (status IN ('simulated_sent','suppressed')),
  simulated         boolean NOT NULL DEFAULT true,
  suppressed_reason text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_key, recipient_user_id, channel)
);

CREATE TABLE audit_events (
  id            bigserial PRIMARY KEY,
  org_id        uuid NOT NULL REFERENCES organizations(id),
  actor_user_id uuid REFERENCES users(id),
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     text NOT NULL,
  data          jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'campuses','org_counters','students','guardian_links','teachers','rooms','programs','groups',
    'enrollments','schedule_series','occurrences','teaching_sessions','teaching_session_events',
    'attendance_records','timeline_events','rate_versions','teaching_earnings','invoices',
    'invoice_installments','payments','payment_allocations','outbox','notifications','audit_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Memberships: a user can always list their own memberships (to pick a school);
-- otherwise only rows of the current tenant are visible.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_visibility ON memberships USING (
  org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
  OR user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
) WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_visibility ON organizations USING (
  id = NULLIF(current_setting('app.org_id', true), '')::uuid
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = organizations.id
             AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid AND m.status = 'active')
);

-- Webhooks arrive without a user; resolve the tenant by slug through a narrow definer function.
CREATE FUNCTION resolve_org_id(p_slug text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id FROM organizations WHERE slug = p_slug AND status = 'active' $$;

-- Background workers list pending work across tenants, then process each item
-- inside that item's tenant context.
CREATE FUNCTION pending_outbox(p_limit int) RETURNS TABLE (id bigint, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id, org_id FROM outbox WHERE processed_at IS NULL AND attempts < 5 ORDER BY id LIMIT p_limit $$;

CREATE FUNCTION open_teaching_sessions() RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id, org_id FROM teaching_sessions WHERE state <> 'ended' $$;
