-- Rollback of 037_campus_scope (DEF-02). Run as the owner role, then delete the schema_migrations row.
-- WARNING: restores the previous behaviour, in which branch managers see every campus.
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT schemaname, tablename FROM pg_policies WHERE policyname = 'campus_scope' LOOP
    EXECUTE format('DROP POLICY campus_scope ON %I.%I', r.schemaname, r.tablename);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS app_staff_user_ok(uuid), app_teacher_ok(uuid), app_teaching_session_ok(uuid), app_occurrence_ok(uuid),
  app_student_ok(uuid), app_group_ok(uuid), app_campus_ok(uuid), app_me(), app_campus_ids(), app_campus_scoped();
DROP TABLE IF EXISTS membership_campuses;
ALTER TABLE memberships DROP COLUMN IF EXISTS all_campuses;
DELETE FROM schema_migrations WHERE name = '037_campus_scope.sql';
COMMIT;
