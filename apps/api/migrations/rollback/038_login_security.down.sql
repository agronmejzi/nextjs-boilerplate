-- Rollback of 038_login_security. Sign-in then relies on the per-IP limit only.
BEGIN;
DROP TABLE IF EXISTS login_throttle;
DELETE FROM schema_migrations WHERE name = '038_login_security.sql';
COMMIT;
