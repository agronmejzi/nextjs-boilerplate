-- 006_student_records: documents/photos in private storage, emergency contacts (requirement 01).

CREATE TABLE student_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  student_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('photo','id_document','contract','medical','other')),
  filename     text NOT NULL,
  content_type text NOT NULL,
  size_bytes   int NOT NULL CHECK (size_bytes > 0),
  sha256       text NOT NULL,
  storage_key  text NOT NULL UNIQUE,
  uploaded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

CREATE TABLE student_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  student_id   uuid NOT NULL,
  name         text NOT NULL,
  relationship text NOT NULL,
  phone        text NOT NULL,
  is_emergency boolean NOT NULL DEFAULT true,
  priority     int NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['student_documents','student_contacts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
