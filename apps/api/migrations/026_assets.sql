-- Requirement 42: assets with QR tags, loans, maintenance history, consumable stock and alerts.

CREATE TABLE assets (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                  uuid NOT NULL REFERENCES organizations(id),
  tag                     text NOT NULL,
  name                    text NOT NULL,
  category                text NOT NULL CHECK (category IN ('computer','projector','lab_equipment','tool','furniture','book','vehicle','other')),
  serial_number           text,
  campus_id               uuid NOT NULL,
  room_id                 uuid,
  location                text,
  custodian_user_id       uuid REFERENCES users(id),
  status                  text NOT NULL DEFAULT 'in_service' CHECK (status IN ('in_service','on_loan','in_repair','retired','lost')),
  purchase_date           date,
  purchase_price_cents    bigint CHECK (purchase_price_cents >= 0),
  warranty_until          date,
  maintenance_every_months int CHECK (maintenance_every_months > 0),
  notes                   text,
  created_at              timestamptz NOT NULL,
  updated_at              timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, tag),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, room_id) REFERENCES rooms(org_id, id)
);

-- History: maintenance, repairs, inspections, notes, and every move, custodian or status change.
CREATE TABLE asset_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  asset_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('created','maintenance','repair','inspection','note','moved','custodian','status','loan','return')),
  on_date     date NOT NULL,
  note        text NOT NULL DEFAULT '',
  cost_cents  bigint CHECK (cost_cents >= 0),
  vendor      text,
  data        jsonb NOT NULL DEFAULT '{}',
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  FOREIGN KEY (org_id, asset_id) REFERENCES assets(org_id, id)
);
CREATE INDEX asset_events_asset ON asset_events (org_id, asset_id, created_at);

CREATE TABLE asset_loans (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  asset_id            uuid NOT NULL,
  borrower_user_id    uuid REFERENCES users(id),
  borrower_student_id uuid,
  borrower_name       text,
  out_at              timestamptz NOT NULL,
  due_on              date NOT NULL,
  condition_out       text NOT NULL DEFAULT '',
  returned_at         timestamptz,
  condition_in        text,
  damaged             boolean,
  created_by          uuid REFERENCES users(id),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, asset_id) REFERENCES assets(org_id, id),
  FOREIGN KEY (org_id, borrower_student_id) REFERENCES students(org_id, id)
);
CREATE UNIQUE INDEX asset_loans_open ON asset_loans (asset_id) WHERE returned_at IS NULL;

CREATE TABLE stock_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  name          text NOT NULL,
  sku           text,
  unit          text NOT NULL,
  campus_id     uuid NOT NULL,
  reorder_level int NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  created_at    timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, campus_id, name),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id)
);

-- Quantity on hand is the sum of movements; adjustments store the difference to the counted quantity.
CREATE TABLE stock_movements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  item_id         uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('in','out','adjust')),
  seq             bigint GENERATED ALWAYS AS IDENTITY,
  delta           int NOT NULL,
  reason          text NOT NULL,
  unit_cost_cents bigint,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL,
  FOREIGN KEY (org_id, item_id) REFERENCES stock_items(org_id, id)
);

ALTER TABLE organizations ADD COLUMN inventory_alerted_on date;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['assets','asset_events','asset_loans','stock_items','stock_movements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Worker: schools whose daily inventory digest has not been sent today.
CREATE FUNCTION orgs_due_inventory_digest(p_day date) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id FROM organizations o WHERE o.status = 'active' AND o.suspended_at IS NULL
        AND (o.inventory_alerted_on IS NULL OR o.inventory_alerted_on < p_day)
        AND EXISTS (SELECT 1 FROM assets a WHERE a.org_id = o.id UNION ALL SELECT 1 FROM stock_items s WHERE s.org_id = o.id) $$;
