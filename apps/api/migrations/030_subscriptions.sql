-- 030_subscriptions: subscription plans, add-ons, entitlements, usage limits and platform invoices (requirement 49).
-- The plan and add-on catalog is platform reference data (no tenant). Subscriptions, their invoices, change requests
-- and events belong to the school and are tenant-scoped; the platform owner reaches them through the school's tenant
-- context, never by trusting a client-supplied id alone.

CREATE TABLE billing_plans (
  code            text PRIMARY KEY,
  name            text NOT NULL,
  monthly_cents   bigint CHECK (monthly_cents >= 0),
  annual_cents    bigint CHECK (annual_cents >= 0),
  limits          jsonb NOT NULL,
  modules         text[] NOT NULL DEFAULT '{}',
  trial_days      int NOT NULL DEFAULT 30,
  position        int NOT NULL DEFAULT 50,
  active          boolean NOT NULL DEFAULT true,
  -- Commercial pricing is never active without the owner's approval.
  pricing_status  text NOT NULL DEFAULT 'illustrative' CHECK (pricing_status IN ('illustrative','approved')),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing_addons (
  code            text PRIMARY KEY,
  monthly_cents   bigint CHECK (monthly_cents >= 0),
  annual_cents    bigint CHECK (annual_cents >= 0),
  active          boolean NOT NULL DEFAULT true,
  pricing_status  text NOT NULL DEFAULT 'illustrative' CHECK (pricing_status IN ('illustrative','approved')),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  org_id               uuid PRIMARY KEY REFERENCES organizations(id),
  plan_code            text NOT NULL REFERENCES billing_plans(code),
  interval             text NOT NULL DEFAULT 'monthly' CHECK (interval IN ('monthly','annual')),
  status               text NOT NULL CHECK (status IN ('pilot','trialing','active','past_due','restricted','cancelled')),
  addons               text[] NOT NULL DEFAULT '{}',
  -- Kept in step with status, plan and add-ons by the service; read on every gated request.
  enabled_modules      text[] NOT NULL DEFAULT '{}',
  -- Price snapshot taken when the plan was chosen: later catalog edits never change a running subscription.
  price_cents          bigint,
  addon_prices         jsonb NOT NULL DEFAULT '{}',
  illustrative         boolean NOT NULL DEFAULT true,
  trial_ends_on        date,
  current_period_start date,
  current_period_end   date,
  grace_days           int NOT NULL DEFAULT 14 CHECK (grace_days BETWEEN 0 AND 60),
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  scheduled_change     jsonb,
  past_due_since       date,
  restricted_since     date,
  processed_on         date,
  created_at           timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL
);

CREATE TABLE subscription_invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  number        text NOT NULL,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  issued_on     date NOT NULL,
  due_on        date NOT NULL,
  lines         jsonb NOT NULL,
  total_cents   bigint NOT NULL CHECK (total_cents >= 0),
  currency      char(3) NOT NULL DEFAULT 'EUR',
  status        text NOT NULL CHECK (status IN ('illustrative','open','paid','void')),
  kind          text NOT NULL DEFAULT 'period' CHECK (kind IN ('period','proration')),
  paid_at       timestamptz,
  payment_reference text,
  voided_reason text,
  created_at    timestamptz NOT NULL,
  UNIQUE (org_id, number),
  UNIQUE (org_id, kind, period_start, period_end)
);

CREATE TABLE subscription_change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  plan_code       text NOT NULL REFERENCES billing_plans(code),
  interval        text NOT NULL CHECK (interval IN ('monthly','annual')),
  addons          text[] NOT NULL DEFAULT '{}',
  note            text,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','applied','declined','withdrawn')),
  decision_reason text,
  requested_by    uuid REFERENCES users(id),
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL
);

-- Every change of plan, status, price or payment, append-only.
CREATE TABLE subscription_events (
  id         bigserial PRIMARY KEY,
  org_id     uuid NOT NULL REFERENCES organizations(id),
  type       text NOT NULL,
  actor_user_id uuid REFERENCES users(id),
  data       jsonb NOT NULL DEFAULT '{}',
  at         timestamptz NOT NULL
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions','subscription_invoices','subscription_change_requests','subscription_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Session: enabled modules of the caller's own schools (used before a school is chosen).
CREATE FUNCTION my_org_modules() RETURNS TABLE (org_id uuid, status text, modules text[])
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT s.org_id, s.status, s.enabled_modules FROM subscriptions s
        WHERE EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = s.org_id AND m.status = 'active'
                      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) $$;

-- Platform owner console: one row per school (no student data).
CREATE FUNCTION platform_list_subscriptions() RETURNS TABLE (
  org_id uuid, status text, plan_code text, "interval" text, addons text[], enabled_modules text[], trial_ends_on date,
  current_period_end date, illustrative boolean, price_cents bigint, open_cents bigint, open_requests int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM assert_platform_admin();
  RETURN QUERY SELECT s.org_id, s.status, s.plan_code, s.interval, s.addons, s.enabled_modules, s.trial_ends_on, s.current_period_end,
    s.illustrative, s.price_cents,
    (SELECT coalesce(sum(i.total_cents), 0)::bigint FROM subscription_invoices i WHERE i.org_id = s.org_id AND i.status = 'open'),
    (SELECT count(*)::int FROM subscription_change_requests r WHERE r.org_id = s.org_id AND r.status = 'open')
  FROM subscriptions s;
END $$;

-- Worker: schools whose subscription needs a daily pass (trial end, period end, overdue invoices).
CREATE FUNCTION orgs_due_billing(p_day date) RETURNS TABLE (id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT s.org_id FROM subscriptions s JOIN organizations o ON o.id = s.org_id
        WHERE o.status = 'active' AND s.status <> 'pilot' AND s.status <> 'cancelled'
          AND (s.processed_on IS NULL OR s.processed_on < p_day) $$;

-- The catalog is changed only by platform owner staff; system processes (startup catalog, seed) may only add rows.
CREATE FUNCTION billing_catalog_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF is_platform_admin() THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'INSERT' AND NULLIF(current_setting('app.user_id', true), '') IS NULL THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER billing_plans_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_plans FOR EACH ROW EXECUTE FUNCTION billing_catalog_guard();
CREATE TRIGGER billing_addons_guard BEFORE INSERT OR UPDATE OR DELETE ON billing_addons FOR EACH ROW EXECUTE FUNCTION billing_catalog_guard();

-- Platform audit entries written by the billing service (the table itself stays private).
CREATE FUNCTION platform_log(p_action text, p_org uuid, p_data jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM assert_platform_admin();
  INSERT INTO platform_audit_events (actor_user_id, action, org_id, data)
    VALUES (NULLIF(current_setting('app.user_id', true), '')::uuid, p_action, p_org, p_data);
END $$;
