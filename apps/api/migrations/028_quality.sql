-- Requirement 44: surveys with anonymity thresholds, complaints and suggestions with action tracking, branch trends.

ALTER TABLE organizations ADD COLUMN quality_settings jsonb NOT NULL DEFAULT '{"autoEndOfCourse": true, "endOfCourseDays": 7}';
ALTER TABLE organizations ADD COLUMN quality_scanned_on date;

CREATE TABLE surveys (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES organizations(id),
  title                text NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('periodic','end_of_course','instructor','facility','custom')),
  audience             text NOT NULL CHECK (audience IN ('learners','guardians','staff')),
  campus_id            uuid,
  group_id             uuid,
  teacher_id           uuid,
  opens_on             date NOT NULL,
  closes_on            date NOT NULL CHECK (closes_on >= opens_on),
  min_responses        int NOT NULL DEFAULT 5 CHECK (min_responses >= 3),
  repeat_every_months  int CHECK (repeat_every_months BETWEEN 1 AND 12),
  questions            jsonb NOT NULL,
  status               text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','open','closed','cancelled')),
  previous_id          uuid,
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id)
);
CREATE UNIQUE INDEX surveys_end_of_course ON surveys (group_id) WHERE kind = 'end_of_course' AND status <> 'cancelled';

-- Who was invited and whether they answered; never which answer is theirs.
CREATE TABLE survey_recipients (
  org_id      uuid NOT NULL REFERENCES organizations(id),
  survey_id   uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users(id),
  campus_id   uuid,
  responded   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (survey_id, user_id),
  FOREIGN KEY (org_id, survey_id) REFERENCES surveys(org_id, id)
);

-- Answers carry no person, only the survey's scope and the respondent's campus, and the day (no time).
CREATE TABLE survey_responses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  survey_id     uuid NOT NULL,
  campus_id     uuid,
  group_id      uuid,
  teacher_id    uuid,
  answers       jsonb NOT NULL,
  submitted_on  date NOT NULL,
  FOREIGN KEY (org_id, survey_id) REFERENCES surveys(org_id, id)
);
CREATE INDEX survey_responses_survey ON survey_responses (org_id, survey_id);

CREATE TABLE feedback_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  number           text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('complaint','suggestion','compliment')),
  category         text NOT NULL CHECK (category IN ('instruction','facility','administration','safety','communication','other')),
  campus_id        uuid,
  group_id         uuid,
  subject          text NOT NULL,
  body             text NOT NULL,
  -- NULL when the person chose to stay anonymous: nobody, not even administrators, can see who wrote it.
  submitted_by     uuid REFERENCES users(id),
  submitter_role   text NOT NULL,
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_review','action_planned','resolved','rejected')),
  severity         text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high')),
  owner_user_id    uuid REFERENCES users(id),
  submitted_on     date NOT NULL,
  created_at       timestamptz NOT NULL,
  resolved_at      timestamptz,
  updated_at       timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id)
);

CREATE TABLE feedback_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  feedback_id  uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('status','owner','note','reply','action')),
  body         text NOT NULL,
  actor_id     uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, feedback_id) REFERENCES feedback_items(org_id, id)
);

-- Corrective actions are staff tasks that point back to their source.
ALTER TABLE tasks ADD COLUMN source jsonb;
CREATE INDEX tasks_source ON tasks ((source->>'kind'), (source->>'id')) WHERE source IS NOT NULL;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['surveys','survey_recipients','survey_responses','feedback_items','feedback_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Worker: active schools whose survey scan has not run today.
CREATE FUNCTION orgs_due_quality_scan(p_day date) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id FROM organizations o WHERE o.status = 'active' AND o.suspended_at IS NULL
        AND (o.quality_scanned_on IS NULL OR o.quality_scanned_on < p_day) $$;
