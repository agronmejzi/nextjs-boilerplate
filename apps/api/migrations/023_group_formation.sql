-- Requirement 37: waitlist of applicants and cohort proposals that staff review before groups are created.

CREATE TABLE waitlist_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  program_id       uuid NOT NULL,
  campus_id        uuid,
  level            text CHECK (level IN ('beginner','intermediate','advanced')),
  first_name       text NOT NULL,
  last_name        text NOT NULL,
  date_of_birth    date,
  email            text,
  phone            text,
  availability     jsonb NOT NULL DEFAULT '[]',
  together_with_id uuid,
  notes            text,
  student_id       uuid,
  lead_id          uuid,
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','lead','student')),
  status           text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','proposed','placed','withdrawn')),
  group_id         uuid,
  proposal_id      uuid,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, lead_id) REFERENCES leads(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id)
);
CREATE INDEX waitlist_program ON waitlist_entries (org_id, program_id, status);

CREATE TABLE cohort_proposals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  program_id  uuid NOT NULL,
  params      jsonb NOT NULL,
  cohorts     jsonb NOT NULL,
  waitlisted  jsonb NOT NULL,
  entry_ids   uuid[] NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','discarded')),
  edits       int NOT NULL DEFAULT 0,
  group_ids   uuid[],
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['waitlist_entries','cohort_proposals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
