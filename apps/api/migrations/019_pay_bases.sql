-- Requirement 20: more pay bases and per-version policy (breaks, rounding, overtime, revenue share, late cancellations).
ALTER TABLE rate_versions DROP CONSTRAINT rate_versions_basis_check;
ALTER TABLE rate_versions ADD CONSTRAINT rate_versions_basis_check CHECK (basis IN (
  'per_60_min','per_45_min','per_session','per_eligible_student',
  'per_day','per_month','base_plus_overtime','revenue_share','per_completed_course'));
ALTER TABLE rate_versions DROP CONSTRAINT rate_versions_rate_cents_check;
ALTER TABLE rate_versions ADD CONSTRAINT rate_versions_rate_cents_check CHECK (rate_cents >= 0);
ALTER TABLE rate_versions
  ADD COLUMN break_paid boolean NOT NULL DEFAULT false,
  ADD COLUMN rounding text NOT NULL DEFAULT 'none' CHECK (rounding IN ('none','down_5','down_15','nearest_15')),
  ADD COLUMN included_minutes int CHECK (included_minutes >= 0),
  ADD COLUMN overtime_rate_cents bigint CHECK (overtime_rate_cents >= 0),
  ADD COLUMN share_basis_points int CHECK (share_basis_points BETWEEN 1 AND 10000),
  ADD COLUMN revenue_basis text NOT NULL DEFAULT 'collected' CHECK (revenue_basis IN ('collected','earned')),
  ADD COLUMN late_cancel_paid boolean NOT NULL DEFAULT false,
  ADD COLUMN late_cancel_hours int NOT NULL DEFAULT 24 CHECK (late_cancel_hours BETWEEN 1 AND 168);

-- The class earning keeps the students counted for a per-student rate.
ALTER TABLE teaching_earnings ADD COLUMN students int;
