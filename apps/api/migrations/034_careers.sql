-- 034_careers: career center (requirement 45). Employers are external accounts with the 'employer' role, limited in
-- authenticate() to /v1/careers/employer. They read only application snapshots that a student (and, for minors, a
-- guardian) chose to send; nothing here references student records they could follow.
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('org_admin','manager','teacher','finance','guardian','student','employer'));

CREATE TABLE career_employers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL, registration_no text NOT NULL, sector text NOT NULL, website text, description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','suspended')),
  verification_note text, verified_by uuid REFERENCES users(id), verified_at timestamptz, suspended_reason text,
  created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL,
  UNIQUE (org_id, id), UNIQUE (org_id, registration_no)
);
CREATE TABLE career_employer_users (
  org_id uuid NOT NULL REFERENCES organizations(id), employer_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (org_id, user_id), FOREIGN KEY (org_id, employer_id) REFERENCES career_employers(org_id, id)
);
-- The student's own career profile (CV). Only the student edits it; staff may read it for matching.
CREATE TABLE career_profiles (
  org_id uuid NOT NULL REFERENCES organizations(id), student_id uuid NOT NULL,
  headline text NOT NULL DEFAULT '', summary text NOT NULL DEFAULT '', skills text[] NOT NULL DEFAULT '{}', languages text[] NOT NULL DEFAULT '{}',
  experience jsonb NOT NULL DEFAULT '[]', contact_email text, updated_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, student_id), FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE TABLE career_vacancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id), employer_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('job','internship')), title text NOT NULL, description text NOT NULL, location text NOT NULL,
  skills text[] NOT NULL DEFAULT '{}', min_age int NOT NULL CHECK (min_age BETWEEN 15 AND 21), paid boolean NOT NULL DEFAULT true, hours_per_week int,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')), closes_on date NOT NULL, closed_reason text,
  created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL,
  UNIQUE (org_id, id), FOREIGN KEY (org_id, employer_id) REFERENCES career_employers(org_id, id)
);
CREATE TABLE career_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  vacancy_id uuid NOT NULL, student_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('awaiting_guardian','consent_declined','submitted','reviewing','interview','offered','hired','rejected','withdrawn')),
  cover_note text NOT NULL DEFAULT '', credential_ids uuid[] NOT NULL DEFAULT '{}', match_score int NOT NULL,
  -- What the employer may read: frozen when the application is sent (after guardian consent for minors).
  snapshot jsonb, minor boolean NOT NULL, consent_by uuid REFERENCES users(id), consent_at timestamptz,
  submitted_at timestamptz, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  UNIQUE (org_id, id), UNIQUE (org_id, vacancy_id, student_id),
  FOREIGN KEY (org_id, vacancy_id) REFERENCES career_vacancies(org_id, id), FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE TABLE career_application_events (
  id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES organizations(id), application_id uuid NOT NULL,
  status text NOT NULL, note text, actor_user_id uuid REFERENCES users(id), at timestamptz NOT NULL,
  FOREIGN KEY (org_id, application_id) REFERENCES career_applications(org_id, id)
);
CREATE TABLE career_placements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  application_id uuid NOT NULL, student_id uuid NOT NULL, employer_id uuid NOT NULL, kind text NOT NULL, start_date date NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL,
  UNIQUE (org_id, application_id),
  FOREIGN KEY (org_id, application_id) REFERENCES career_applications(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id), FOREIGN KEY (org_id, employer_id) REFERENCES career_employers(org_id, id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['career_employers','career_employer_users','career_profiles','career_vacancies','career_applications','career_application_events','career_placements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
