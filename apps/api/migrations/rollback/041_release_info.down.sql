-- Rollback of 041_release_info. /version then fails until the API build is rolled back too.
BEGIN;
DROP FUNCTION IF EXISTS latest_migration();
DELETE FROM schema_migrations WHERE name = '041_release_info.sql';
COMMIT;
