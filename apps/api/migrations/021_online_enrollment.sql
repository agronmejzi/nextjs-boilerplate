-- Requirement 35: online enrollment (applications, versioned contracts, electronic signature).
CREATE TABLE contract_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  version     int NOT NULL,
  title       text NOT NULL,
  body        text NOT NULL,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL,
  UNIQUE (org_id, version),
  UNIQUE (org_id, id)
);

CREATE TABLE enrollment_applications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  number              text NOT NULL,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','completed','rejected')),
  review_reason       text,
  token_hash          text NOT NULL UNIQUE,
  code_hash           text NOT NULL,
  email               text NOT NULL,
  phone               text,
  data                jsonb NOT NULL DEFAULT '{}',
  step                text NOT NULL DEFAULT 'student',
  group_id            uuid,
  installments        int NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 12),
  payment_choice      text CHECK (payment_choice IN ('card_sandbox','at_school')),
  contract_id         uuid,
  contract_text       text,
  contract_sha256     text,
  signer_name         text,
  signer_relationship text,
  signed_at           timestamptz,
  signed_ip           text,
  signed_user_agent   text,
  lead_id             uuid,
  student_id          uuid,
  enrollment_id       uuid,
  invoice_id          uuid,
  decided_by          uuid REFERENCES users(id),
  submitted_at        timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz NOT NULL,
  updated_at          timestamptz NOT NULL,
  expires_at          timestamptz NOT NULL,
  UNIQUE (org_id, number),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES contract_templates(org_id, id),
  FOREIGN KEY (org_id, lead_id) REFERENCES leads(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
CREATE INDEX enrollment_applications_email ON enrollment_applications (org_id, email);

CREATE TABLE application_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  application_id uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('photo','id_document','other')),
  filename       text NOT NULL,
  content_type   text NOT NULL,
  size_bytes     int NOT NULL,
  sha256         text NOT NULL,
  storage_key    text NOT NULL,
  created_at     timestamptz NOT NULL,
  FOREIGN KEY (org_id, application_id) REFERENCES enrollment_applications(org_id, id)
);

-- Status history of an application. Append-only.
CREATE TABLE application_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  application_id uuid NOT NULL,
  kind           text NOT NULL,
  data           jsonb NOT NULL DEFAULT '{}',
  actor_user_id  uuid REFERENCES users(id),
  at             timestamptz NOT NULL,
  seq            bigint GENERATED ALWAYS AS IDENTITY,
  FOREIGN KEY (org_id, application_id) REFERENCES enrollment_applications(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contract_templates','enrollment_applications','application_documents','application_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- The applicant's bearer token decides the school for every later call; returns only ids.
CREATE FUNCTION application_for_token(p_hash text) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT a.id, a.org_id FROM enrollment_applications a JOIN organizations o ON o.id = a.org_id
        WHERE a.token_hash = p_hash AND o.status = 'active' AND o.suspended_at IS NULL $$;
