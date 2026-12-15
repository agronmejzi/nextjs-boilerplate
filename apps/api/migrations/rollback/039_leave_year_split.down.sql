-- Rollback of 039_leave_year_split. Parts already created stay as independent requests.
BEGIN;
DROP INDEX IF EXISTS leave_requests_split_group;
ALTER TABLE leave_requests DROP COLUMN IF EXISTS split_group;
DELETE FROM schema_migrations WHERE name = '039_leave_year_split.sql';
COMMIT;
