-- 033_wallet: student wallet (requirement 41), sandbox only. The ledger is append-only: balances are sums, refunds
-- and corrections are new entries, and every row carries `simulated` (always true until real money is allowed).
ALTER TABLE organizations ADD COLUMN wallet_mode text NOT NULL DEFAULT 'off' CHECK (wallet_mode IN ('off','sandbox'));

CREATE TABLE wallet_settings (
  org_id uuid NOT NULL REFERENCES organizations(id), student_id uuid NOT NULL,
  daily_limit_cents bigint, category_limits jsonb NOT NULL DEFAULT '{}', blocked_categories text[] NOT NULL DEFAULT '{}',
  low_balance_cents bigint NOT NULL DEFAULT 500, updated_by uuid REFERENCES users(id), updated_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, student_id), FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

-- Top-ups as the payment partner would report them; the ledger entry is written only on confirmation.
CREATE TABLE wallet_topups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id), student_id uuid NOT NULL,
  guardian_user_id uuid NOT NULL REFERENCES users(id), amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  status text NOT NULL CHECK (status IN ('pending','confirmed','failed')), provider text NOT NULL DEFAULT 'sandbox',
  provider_ref text NOT NULL, idempotency_key text NOT NULL, created_at timestamptz NOT NULL, confirmed_at timestamptz,
  UNIQUE (org_id, idempotency_key), UNIQUE (provider, provider_ref), UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

CREATE TABLE wallet_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id), student_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('topup','purchase','refund')), amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  category text, merchant text, topup_id uuid, refund_of uuid, reason text, local_date date NOT NULL,
  simulated boolean NOT NULL DEFAULT true CHECK (simulated), recorded_by uuid REFERENCES users(id),
  idempotency_key text NOT NULL, at timestamptz NOT NULL,
  UNIQUE (org_id, idempotency_key), UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, topup_id) REFERENCES wallet_topups(org_id, id),
  CHECK ((kind = 'purchase') = (amount_cents < 0))
);
CREATE INDEX wallet_entries_student ON wallet_entries (org_id, student_id, at DESC);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['wallet_settings','wallet_topups','wallet_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
