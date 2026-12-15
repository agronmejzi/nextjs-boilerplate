-- 037_campus_scope (DEF-02): branch (campus) authorization enforced by the database.
--
-- Until now memberships.campus_id was only used for notifications: a branch manager saw every student, class and
-- teacher pay of the institution. This migration adds campus scoping as RESTRICTIVE row-level security policies on
-- top of the existing tenant isolation, so every query (lists, totals, searches, exports, reports, dashboards and
-- assistant answers) is limited the same way without relying on each service remembering a filter.
--
-- The API sets app.campus_ids (comma-separated campus ids) only for campus-scoped principals: managers and finance
-- staff who are not authorized for every campus. Administrators, teachers, guardians, students, employers, platform
-- support and the background worker leave it empty, and the policies then change nothing for them.
-- A scoped principal with no campus at all gets a sentinel value and sees no campus-bound data (deny by default).
--
-- Additive and reversible: rollback = 037_campus_scope.down.sql (drops the policies, functions, table and column).

-- ---------------------------------------------------------------- who is authorized for which campuses
ALTER TABLE memberships ADD COLUMN all_campuses boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN memberships.all_campuses IS 'Manager/finance authorized for every campus of the institution (director). Ignored for other roles.';

-- Extra campuses for a manager who runs more than one branch (memberships.campus_id is the first one).
CREATE TABLE membership_campuses (
  org_id        uuid NOT NULL REFERENCES organizations(id),
  membership_id uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  campus_id     uuid NOT NULL,
  PRIMARY KEY (membership_id, campus_id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);
ALTER TABLE membership_campuses ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON membership_campuses
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

-- Existing managers and finance staff without a campus saw everything before: keep that access explicitly so the
-- upgrade does not lock anyone out. New memberships default to "no campus" until an administrator assigns one.
UPDATE memberships SET all_campuses = true WHERE campus_id IS NULL AND role IN ('manager', 'finance');

-- ---------------------------------------------------------------- helper functions
CREATE FUNCTION app_campus_scoped() RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.campus_ids', true), '') <> '' $$;

CREATE FUNCTION app_campus_ids() RETURNS uuid[] LANGUAGE sql STABLE
  AS $$ SELECT string_to_array(NULLIF(current_setting('app.campus_ids', true), ''), ',')::uuid[] $$;

CREATE FUNCTION app_me() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- NULL campus = institution-wide row (e.g. an announcement for everyone): visible to every campus.
CREATE FUNCTION app_campus_ok(c uuid) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT NOT app_campus_scoped() OR c IS NULL OR c = ANY(app_campus_ids()) $$;

-- The functions below look across tables, so they run as the owner (SECURITY DEFINER) and are not themselves subject
-- to these policies. They only answer yes/no for an id the caller already sees through tenant isolation.
CREATE FUNCTION app_group_ok(g uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR g IS NULL
           OR EXISTS (SELECT 1 FROM groups WHERE id = g AND campus_id = ANY(app_campus_ids())) $$;

-- A student belongs to a campus through their home campus or an active enrollment in one of its groups.
CREATE FUNCTION app_student_ok(s uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR s IS NULL
           OR EXISTS (SELECT 1 FROM students WHERE id = s AND campus_id = ANY(app_campus_ids()))
           OR EXISTS (SELECT 1 FROM enrollments e JOIN groups g ON g.id = e.group_id
                      WHERE e.student_id = s AND e.status = 'active' AND g.campus_id = ANY(app_campus_ids())) $$;

-- A class (occurrence) is in a campus through its group or its room. People always see their own classes.
CREATE FUNCTION app_occurrence_ok(o uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR o IS NULL
           OR EXISTS (SELECT 1 FROM occurrences oc JOIN groups g ON g.id = oc.group_id JOIN rooms r ON r.id = oc.room_id
                      WHERE oc.id = o AND (g.campus_id = ANY(app_campus_ids()) OR r.campus_id = ANY(app_campus_ids())))
           OR EXISTS (SELECT 1 FROM occurrences oc JOIN teachers t ON t.id = oc.teacher_id WHERE oc.id = o AND t.user_id = app_me()) $$;

CREATE FUNCTION app_teaching_session_ok(ts uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR ts IS NULL
           OR EXISTS (SELECT 1 FROM teaching_sessions WHERE id = ts AND app_occurrence_ok(occurrence_id)) $$;

-- A teacher belongs to a campus through their staff profile or through classes there in the last year or the future.
CREATE FUNCTION app_teacher_ok(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR t IS NULL
           OR EXISTS (SELECT 1 FROM teachers WHERE id = t AND user_id = app_me())
           OR EXISTS (SELECT 1 FROM teachers te JOIN staff_profiles sp ON sp.org_id = te.org_id AND sp.user_id = te.user_id
                      WHERE te.id = t AND sp.campus_id = ANY(app_campus_ids()))
           OR EXISTS (SELECT 1 FROM schedule_series ss JOIN groups g ON g.id = ss.group_id
                      WHERE ss.teacher_id = t AND g.campus_id = ANY(app_campus_ids()))
           OR EXISTS (SELECT 1 FROM occurrences oc JOIN groups g ON g.id = oc.group_id
                      WHERE oc.teacher_id = t AND g.campus_id = ANY(app_campus_ids()) AND oc.local_date >= current_date - 365) $$;

-- A staff member (by user id) belongs to a campus through their profile, membership or teaching there.
CREATE FUNCTION app_staff_user_ok(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT NOT app_campus_scoped() OR u IS NULL OR u = app_me()
           OR EXISTS (SELECT 1 FROM staff_profiles WHERE user_id = u AND org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
                      AND campus_id = ANY(app_campus_ids()))
           OR EXISTS (SELECT 1 FROM memberships WHERE user_id = u AND org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
                      AND status = 'active' AND campus_id = ANY(app_campus_ids()))
           OR EXISTS (SELECT 1 FROM teachers WHERE user_id = u AND org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
                      AND app_teacher_ok(id)) $$;

-- ---------------------------------------------------------------- restrictive policies
-- Each policy is ANDed with tenant_isolation. "NOT app_campus_scoped() OR ..." keeps unscoped requests cheap.
DO $$
DECLARE
  spec text[];
  specs text[][] := ARRAY[
    -- campus column
    ARRAY['campuses',               'app_campus_ok(id)'],
    ARRAY['rooms',                  'app_campus_ok(campus_id)'],
    ARRAY['groups',                 'app_campus_ok(campus_id)'],
    ARRAY['calendar_events',        'app_campus_ok(campus_id)'],
    ARRAY['access_devices',         'app_campus_ok(campus_id)'],
    ARRAY['campus_presence_events', 'app_campus_ok(campus_id)'],
    ARRAY['announcements',          'app_campus_ok(campus_id)'],
    ARRAY['overhead_costs',         'app_campus_ok(campus_id)'],
    ARRAY['leads',                  'app_campus_ok(campus_id)'],
    ARRAY['lead_tasks',             'app_campus_ok(campus_id)'],
    ARRAY['waitlist_entries',       'app_campus_ok(campus_id)'],
    ARRAY['assets',                 'app_campus_ok(campus_id)'],
    ARRAY['stock_items',            'app_campus_ok(campus_id)'],
    ARRAY['surveys',                'app_campus_ok(campus_id)'],
    ARRAY['survey_responses',       'app_campus_ok(campus_id)'],
    ARRAY['feedback_items',         'app_campus_ok(campus_id)'],
    -- students and their records
    ARRAY['students',               'app_student_ok(id)'],
    ARRAY['guardian_links',         'app_student_ok(student_id)'],
    ARRAY['attendance_records',     'app_student_ok(student_id)'],
    ARRAY['timeline_events',        'app_student_ok(student_id)'],
    ARRAY['invoices',               'app_student_ok(student_id)'],
    ARRAY['payments',               'app_student_ok(student_id)'],
    ARRAY['notifications',          'app_student_ok(student_id)'],
    ARRAY['student_documents',      'app_student_ok(student_id)'],
    ARRAY['student_contacts',       'app_student_ok(student_id)'],
    ARRAY['student_credentials',    'app_student_ok(student_id)'],
    ARRAY['campus_unconfirmed_alerts', 'app_student_ok(student_id)'],
    ARRAY['daily_reports',          'app_student_ok(student_id)'],
    ARRAY['submissions',            'app_student_ok(student_id)'],
    ARRAY['grades',                 'app_student_ok(student_id)'],
    ARRAY['support_flags',          'app_student_ok(student_id)'],
    ARRAY['support_corrections',    'app_student_ok(student_id)'],
    ARRAY['certificates',           'app_student_ok(student_id)'],
    ARRAY['transport_assignments',  'app_student_ok(student_id)'],
    ARRAY['enrollment_applications','app_student_ok(student_id) AND app_group_ok(group_id)'],
    -- classes
    ARRAY['enrollments',            'app_group_ok(group_id)'],
    ARRAY['schedule_series',        'app_group_ok(group_id)'],
    ARRAY['occurrences',            'app_occurrence_ok(id)'],
    ARRAY['lessons',                'app_group_ok(group_id)'],
    ARRAY['assessments',            'app_group_ok(group_id)'],
    ARRAY['group_costs',            'app_group_ok(group_id)'],
    ARRAY['teaching_sessions',      'app_occurrence_ok(occurrence_id)'],
    ARRAY['occurrence_changes',     'app_occurrence_ok(occurrence_id)'],
    ARRAY['substitutions',          'app_occurrence_ok(occurrence_id)'],
    ARRAY['teaching_explanations',  'app_occurrence_ok(occurrence_id)'],
    ARRAY['missed_class_reviews',   'app_occurrence_ok(occurrence_id)'],
    -- teachers, pay and HR
    ARRAY['teachers',               'app_teacher_ok(id)'],
    ARRAY['teacher_qualifications', 'app_teacher_ok(teacher_id)'],
    ARRAY['rate_versions',          'app_teacher_ok(teacher_id) AND app_group_ok(group_id)'],
    ARRAY['teaching_earnings',      'app_teaching_session_ok(teaching_session_id)'],
    ARRAY['pay_statements',         'app_teacher_ok(teacher_id)'],
    ARRAY['pay_adjustments',        'app_teacher_ok(teacher_id)'],
    ARRAY['pay_disbursements',      'app_teacher_ok(teacher_id)'],
    ARRAY['pay_correction_requests','app_teacher_ok(teacher_id)'],
    ARRAY['staff_profiles',         'app_staff_user_ok(user_id)'],
    ARRAY['staff_records',          'app_staff_user_ok(user_id)'],
    ARRAY['leave_requests',         'app_staff_user_ok(user_id)'],
    ARRAY['leave_ledger',           'app_staff_user_ok(user_id)'],
    ARRAY['staff_shift_events',     'app_staff_user_ok(user_id)'],
    ARRAY['staff_overtime_decisions','app_staff_user_ok(user_id)'],
    ARRAY['hr_cases',               'app_staff_user_ok(requester_id)']
  ];
BEGIN
  FOREACH spec SLICE 1 IN ARRAY specs LOOP
    EXECUTE format('CREATE POLICY campus_scope ON %I AS RESTRICTIVE USING (NOT app_campus_scoped() OR (%s)) WITH CHECK (NOT app_campus_scoped() OR (%s))',
                   spec[1], spec[2], spec[2]);
  END LOOP;
END $$;

-- Staff directory: a scoped manager sees staff of their campuses (and families/students as before; their records are
-- scoped above). Users always see their own memberships, which sign-in needs before any scope is set.
CREATE POLICY campus_scope ON memberships AS RESTRICTIVE
  USING (NOT app_campus_scoped() OR user_id = app_me() OR role IN ('guardian', 'student', 'employer') OR app_staff_user_ok(user_id))
  WITH CHECK (NOT app_campus_scoped() OR role IN ('guardian', 'student', 'employer') OR app_staff_user_ok(user_id));
