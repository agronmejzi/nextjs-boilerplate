-- 010_learning: lessons and materials, assignments, quizzes from question banks, rubrics,
-- submissions, configurable grading scales, draft grades, publication and corrections (requirement 07).

CREATE TABLE grading_scales (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('numeric','percentage','pass_fail')),
  min_value   numeric(7,2) NOT NULL,
  max_value   numeric(7,2) NOT NULL,
  pass_value  numeric(7,2) NOT NULL,
  step        numeric(7,2) NOT NULL DEFAULT 1 CHECK (step > 0),
  -- Optional labels, e.g. [{"min":5,"label":"Shkëlqyeshëm"}], highest first.
  bands       jsonb NOT NULL DEFAULT '[]',
  is_default  boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, name),
  CHECK (max_value > min_value AND pass_value BETWEEN min_value AND max_value)
);
CREATE UNIQUE INDEX grading_scales_one_default ON grading_scales (org_id) WHERE is_default;

CREATE TABLE lessons (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  group_id      uuid NOT NULL,
  occurrence_id uuid,
  title         text NOT NULL,
  body          text NOT NULL DEFAULT '',
  published_at  timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, occurrence_id) REFERENCES occurrences(org_id, id)
);

CREATE TABLE question_bank (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  program_id  uuid NOT NULL,
  topic       text NOT NULL DEFAULT '',
  kind        text NOT NULL CHECK (kind IN ('single_choice','multiple_choice','short_text')),
  prompt      text NOT NULL,
  options     jsonb NOT NULL DEFAULT '[]',
  -- Indexes of correct options (choice) or accepted answers (short text, compared case-insensitively).
  correct     jsonb NOT NULL DEFAULT '[]',
  points      int NOT NULL CHECK (points BETWEEN 1 AND 100),
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  archived_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id)
);

CREATE TABLE assessments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  group_id            uuid NOT NULL,
  scale_id            uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('homework','project','quiz','test','exam','participation')),
  title               text NOT NULL,
  instructions        text NOT NULL DEFAULT '',
  weight              int NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 100),
  -- When the test/exam takes place (shown in calendars) and when work is due.
  scheduled_at        timestamptz,
  due_at              timestamptz,
  accepts_submissions boolean NOT NULL DEFAULT true,
  allow_late          boolean NOT NULL DEFAULT true,
  -- [{"id":"c1","title":"Code quality","maxPoints":4}]
  rubric              jsonb,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','cancelled')),
  published_at        timestamptz,
  created_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, scale_id) REFERENCES grading_scales(org_id, id)
);

CREATE TABLE assessment_questions (
  org_id        uuid NOT NULL REFERENCES organizations(id),
  assessment_id uuid NOT NULL,
  question_id   uuid NOT NULL,
  position      int NOT NULL,
  points        int NOT NULL CHECK (points BETWEEN 1 AND 100),
  PRIMARY KEY (assessment_id, question_id),
  FOREIGN KEY (org_id, assessment_id) REFERENCES assessments(org_id, id),
  FOREIGN KEY (org_id, question_id) REFERENCES question_bank(org_id, id)
);

-- Files attached to a lesson (materials), an assessment (instructions) or a submission (student work).
CREATE TABLE learning_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  owner_type    text NOT NULL CHECK (owner_type IN ('lesson','assessment','submission')),
  owner_id      uuid NOT NULL,
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    int NOT NULL,
  sha256        text NOT NULL,
  storage_key   text NOT NULL,
  uploaded_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
CREATE INDEX learning_files_owner ON learning_files (owner_type, owner_id);

CREATE TABLE submissions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  assessment_id uuid NOT NULL,
  student_id    uuid NOT NULL,
  body          text NOT NULL DEFAULT '',
  answers       jsonb,
  auto_points   numeric(7,2),
  auto_max      int,
  needs_review  boolean NOT NULL DEFAULT false,
  submitted_at  timestamptz NOT NULL,
  late          boolean NOT NULL DEFAULT false,
  attempts      int NOT NULL DEFAULT 1,
  submitted_by  uuid REFERENCES users(id),
  UNIQUE (org_id, id),
  UNIQUE (assessment_id, student_id),
  FOREIGN KEY (org_id, assessment_id) REFERENCES assessments(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

-- Current grade per student and assessment. Every change is also written to grade_versions.
CREATE TABLE grades (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  assessment_id  uuid NOT NULL,
  student_id     uuid NOT NULL,
  score          numeric(7,2),
  excused        boolean NOT NULL DEFAULT false,
  rubric_scores  jsonb,
  feedback       text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  version        int NOT NULL DEFAULT 1,
  published_at   timestamptz,
  published_by   uuid REFERENCES users(id),
  updated_by     uuid REFERENCES users(id),
  updated_at     timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (assessment_id, student_id),
  FOREIGN KEY (org_id, assessment_id) REFERENCES assessments(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  CHECK (excused OR score IS NOT NULL)
);

CREATE TABLE grade_versions (
  id         bigserial PRIMARY KEY,
  org_id     uuid NOT NULL REFERENCES organizations(id),
  grade_id   uuid NOT NULL,
  version    int NOT NULL,
  action     text NOT NULL CHECK (action IN ('drafted','published','corrected')),
  score      numeric(7,2),
  excused    boolean NOT NULL,
  feedback   text NOT NULL,
  reason     text,
  actor_id   uuid REFERENCES users(id),
  at         timestamptz NOT NULL,
  FOREIGN KEY (org_id, grade_id) REFERENCES grades(org_id, id)
);

-- Students sign in with their own account (student portal).
CREATE UNIQUE INDEX students_one_user ON students (org_id, user_id) WHERE user_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['grading_scales','lessons','question_bank','assessments','assessment_questions','learning_files',
                           'submissions','grades','grade_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
