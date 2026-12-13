-- Requirement 34: admissions CRM.
-- Unguessable key for the school's public inquiry form (gen_random_uuid uses a strong random source).
ALTER TABLE organizations ADD COLUMN lead_form_key text UNIQUE
  DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
UPDATE organizations SET lead_form_key = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') WHERE lead_form_key IS NULL;

CREATE TABLE leads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  number           text NOT NULL,
  source           text NOT NULL CHECK (source IN ('web_form','facebook','instagram','whatsapp','manual','referral','walk_in')),
  campaign         text,
  first_name       text NOT NULL,
  last_name        text,
  email            text,
  phone            text,
  guardian_name    text,
  date_of_birth    date,
  program_id       uuid,
  campus_id        uuid,
  stage            text NOT NULL DEFAULT 'new' CHECK (stage IN ('new','contacted','appointment','applied','enrolled','lost')),
  lost_reason      text,
  assigned_user_id uuid REFERENCES users(id),
  consent_contact  boolean NOT NULL DEFAULT false,
  student_id       uuid,
  converted_at     timestamptz,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  UNIQUE (org_id, number),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE INDEX leads_email ON leads (org_id, email) WHERE email IS NOT NULL;
CREATE INDEX leads_phone ON leads (org_id, phone) WHERE phone IS NOT NULL;

-- Communication history and pipeline events. Append-only.
CREATE TABLE lead_activities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  lead_id       uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('inquiry','note','call','email','whatsapp','sms','meeting','stage_change','assignment','conversion','task')),
  body          text,
  outbound      boolean NOT NULL DEFAULT false,
  simulated     boolean NOT NULL DEFAULT false,
  data          jsonb NOT NULL DEFAULT '{}',
  actor_user_id uuid REFERENCES users(id),
  at            timestamptz NOT NULL,
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  FOREIGN KEY (org_id, lead_id) REFERENCES leads(org_id, id)
);
CREATE INDEX lead_activities_lead ON lead_activities (lead_id, seq);

CREATE TABLE lead_tasks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  lead_id          uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('reminder','appointment')),
  title            text NOT NULL,
  due_at           timestamptz NOT NULL,
  campus_id        uuid,
  assigned_user_id uuid REFERENCES users(id),
  done_at          timestamptz,
  reminded_at      timestamptz,
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL,
  FOREIGN KEY (org_id, lead_id) REFERENCES leads(org_id, id)
);

CREATE TABLE campaign_costs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  source       text NOT NULL,
  campaign     text,
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  note         text NOT NULL,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL
);

-- Pages and WhatsApp numbers a school registered; incoming provider events are routed by these, never by a tenant id in the payload.
CREATE TABLE lead_source_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  provider    text NOT NULL CHECK (provider IN ('facebook','instagram','whatsapp')),
  external_id text NOT NULL,
  label       text NOT NULL,
  created_at  timestamptz NOT NULL,
  UNIQUE (provider, external_id)
);
CREATE TABLE lead_provider_events (
  provider  text NOT NULL,
  event_id  text NOT NULL,
  org_id    uuid NOT NULL REFERENCES organizations(id),
  lead_id   uuid,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (provider, event_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads','lead_activities','lead_tasks','campaign_costs','lead_source_accounts','lead_provider_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Tenant lookups for unauthenticated intake (form key, provider account). Return only the org id.
CREATE FUNCTION org_for_lead_form(p_key text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id FROM organizations WHERE lead_form_key = p_key AND status = 'active' AND suspended_at IS NULL $$;
CREATE FUNCTION org_for_lead_source(p_provider text, p_external text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT a.org_id FROM lead_source_accounts a JOIN organizations o ON o.id = a.org_id
        WHERE a.provider = p_provider AND a.external_id = p_external AND o.status = 'active' AND o.suspended_at IS NULL $$;

-- Worker: open follow-up tasks that are due and not yet reminded, across schools.
CREATE FUNCTION due_lead_tasks(p_now timestamptz) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT t.id, t.org_id FROM lead_tasks t WHERE t.done_at IS NULL AND t.reminded_at IS NULL AND t.due_at <= p_now + interval '15 minutes' $$;
