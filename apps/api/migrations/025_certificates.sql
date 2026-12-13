-- Requirement 39: certificate templates, issued certificates with serials, public verification, renewal reminders.

ALTER TABLE organizations
  ADD COLUMN certificate_prefix text NOT NULL DEFAULT 'CERT' CHECK (certificate_prefix ~ '^[A-Z0-9]{2,8}$'),
  ADD COLUMN brand_color text NOT NULL DEFAULT '#1e3a8a' CHECK (brand_color ~ '^#[0-9a-fA-F]{6}$'),
  ADD COLUMN certificate_public_name text NOT NULL DEFAULT 'masked' CHECK (certificate_public_name IN ('masked','full'));

CREATE TABLE certificate_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('certificate','diploma')),
  title           text NOT NULL,
  body            text NOT NULL,
  signatories     jsonb NOT NULL,
  validity_months int CHECK (validity_months > 0),
  program_id      uuid,
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id)
);

-- What was printed is kept as issued (title, holder, text, signatories); only the status changes later.
CREATE TABLE certificates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  serial           text NOT NULL,
  template_id      uuid NOT NULL,
  student_id       uuid NOT NULL,
  group_id         uuid,
  program_id       uuid,
  kind             text NOT NULL CHECK (kind IN ('certificate','diploma')),
  title            text NOT NULL,
  holder_name      text NOT NULL,
  body             text NOT NULL,
  signatories      jsonb NOT NULL,
  issued_on        date NOT NULL,
  expires_on       date,
  status           text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','revoked','superseded')),
  revoked_reason   text,
  revoked_at       timestamptz,
  revoked_by       uuid REFERENCES users(id),
  renewed_from_id  uuid,
  superseded_by_id uuid,
  reminder_sent_at timestamptz,
  issued_by        uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (serial),
  FOREIGN KEY (org_id, template_id) REFERENCES certificate_templates(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, group_id) REFERENCES groups(org_id, id),
  FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  CHECK (expires_on IS NULL OR expires_on > issued_on)
);
CREATE INDEX certificates_student ON certificates (org_id, student_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['certificate_templates','certificates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Public verification: only the minimum, only for a certificate id the API has already authenticated by its token.
CREATE FUNCTION certificate_public(p_id uuid) RETURNS TABLE (
  serial text, kind text, title text, holder_name text, school text, issued_on date, expires_on date, status text, public_name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT c.serial, c.kind, c.title, c.holder_name, o.name, c.issued_on, c.expires_on, c.status, o.certificate_public_name
        FROM certificates c JOIN organizations o ON o.id = c.org_id WHERE c.id = p_id AND o.status = 'active' $$;

-- Worker: valid certificates expiring within 30 days that have not been reminded.
CREATE FUNCTION due_certificate_reminders(p_now timestamptz) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT c.id, c.org_id FROM certificates c WHERE c.status = 'valid' AND c.reminder_sent_at IS NULL
        AND c.expires_on IS NOT NULL AND c.expires_on <= (p_now + interval '30 days')::date AND c.expires_on >= p_now::date $$;
