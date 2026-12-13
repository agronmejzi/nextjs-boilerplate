-- Requirement 25: files attached to HR records (contracts, certificates, evaluations). Same storage rules as leave documents.
CREATE TABLE staff_record_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  record_id    uuid NOT NULL,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  size_bytes   int NOT NULL,
  storage_key  text NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  uploaded_at  timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, record_id) REFERENCES staff_records(org_id, id)
);
CREATE INDEX staff_record_files_record ON staff_record_files (org_id, record_id);

ALTER TABLE staff_record_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_record_files
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);
