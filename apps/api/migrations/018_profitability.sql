-- Requirement 24: cost inputs for course profitability. Entries are append-only; corrections are negative entries.
ALTER TABLE rooms ADD COLUMN hourly_cost_cents bigint NOT NULL DEFAULT 0 CHECK (hourly_cost_cents >= 0);

CREATE TABLE group_costs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  group_id     uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('material','other')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  incurred_on  date NOT NULL,
  note         text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id)
);

CREATE TABLE overhead_costs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  campus_id    uuid,
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  note         text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL,
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['group_costs','overhead_costs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
