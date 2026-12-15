-- 039_leave_year_split (DEF-15): a leave request that crosses the new year is stored as one part per year, linked by
-- split_group, so balances, approval and cancellation stay per year and history is kept. Additive; null = not split.
ALTER TABLE leave_requests ADD COLUMN split_group uuid;
CREATE INDEX leave_requests_split_group ON leave_requests (org_id, split_group) WHERE split_group IS NOT NULL;
