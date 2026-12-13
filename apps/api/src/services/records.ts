/**
 * Requirement 01: documents and photos (private storage, validated uploads,
 * short-lived signed links), emergency contacts, and CSV import with preview,
 * per-row errors and an error export.
 */
import { createHash, randomUUID } from 'node:crypto';
import { CreateStudentInput, parseCsv, toCsv, type StudentImportInput, type StudentContactInput, type UploadDocumentInput } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, type ObjectStorage } from '../storage';
import { audit } from './audit';
import { createStudent, findDuplicates } from './students';

const SENSITIVE_KINDS = new Set(['medical']);

export async function uploadDocument(db: Db, p: Principal, storage: ObjectStorage, studentId: string, input: UploadDocumentInput) {
  const s = await maybeOne(db, `SELECT id FROM students WHERE id = $1`, [studentId]);
  if (!s) throw notFound('Student');
  if (SENSITIVE_KINDS.has(input.kind) && !hasPermission(p, 'students.documents.sensitive')) throw forbidden('Medical documents need special permission');
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.length === 0 || data.length > MAX_UPLOAD_BYTES) throw badRequest('file_size', 'Files must be between 1 byte and 5 MB');
  // The declared type must match the file's actual signature (no trusting the extension or header alone).
  if (!ALLOWED_TYPES[input.contentType]?.(data)) throw badRequest('file_type_mismatch', 'The file content does not match its type. Allowed: JPEG, PNG, PDF.');
  if (input.kind === 'photo' && input.contentType === 'application/pdf') throw badRequest('photo_type', 'A photo must be JPEG or PNG');
  const key = `${p.orgId}/${randomUUID()}`;
  await storage.put(key, data);
  const doc = await one<{ id: string }>(
    db,
    `INSERT INTO student_documents (org_id, student_id, kind, filename, content_type, size_bytes, sha256, storage_key, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [p.orgId, studentId, input.kind, input.filename.replace(/[^\p{L}\p{N}._ -]/gu, '_'), input.contentType, data.length,
      createHash('sha256').update(data).digest('hex'), key, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'student_document.uploaded', 'student_document', doc.id, { studentId, kind: input.kind, size: data.length });
  return doc;
}

export async function listDocuments(db: Db, p: Principal, studentId: string) {
  const rows = await many(
    db,
    `SELECT id, kind, filename, content_type AS "contentType", size_bytes AS "sizeBytes", created_at AS "createdAt"
     FROM student_documents WHERE student_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC`,
    [studentId],
  );
  // Sensitive documents are not even listed without the permission.
  return rows.filter((r) => !SENSITIVE_KINDS.has(r.kind) || hasPermission(p, 'students.documents.sensitive'));
}

export async function loadDocumentForRead(db: Db, p: Principal | null, docId: string) {
  const d = await maybeOne(db, `SELECT * FROM student_documents WHERE id = $1 AND deleted_at IS NULL`, [docId]);
  if (!d) throw notFound('Document');
  if (p && SENSITIVE_KINDS.has(d.kind) && !hasPermission(p, 'students.documents.sensitive')) throw notFound('Document');
  return d as { id: string; org_id: string; kind: string; filename: string; content_type: string; storage_key: string };
}

export async function addContact(db: Db, p: Principal, studentId: string, input: StudentContactInput) {
  const s = await maybeOne(db, `SELECT id FROM students WHERE id = $1`, [studentId]);
  if (!s) throw notFound('Student');
  const c = await one(db,
    `INSERT INTO student_contacts (org_id, student_id, name, relationship, phone, is_emergency, priority) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, studentId, input.name, input.relationship, input.phone, input.isEmergency, input.priority]);
  await audit(db, p.orgId, p.userId, 'student_contact.added', 'student_contact', c.id, { studentId });
  return c;
}

export async function listContacts(db: Db, studentId: string) {
  return many(db,
    `SELECT id, name, relationship, phone, is_emergency AS "isEmergency", priority FROM student_contacts WHERE student_id = $1 ORDER BY priority, name`,
    [studentId]);
}

// ------------------------------------------------------------------ CSV import

const COLUMNS = ['first_name', 'last_name', 'date_of_birth', 'email', 'phone', 'campus'] as const;

/** Accepts YYYY-MM-DD or the local DD.MM.YYYY / DD/MM/YYYY. */
function normalizeDate(v: string): string | null {
  const t = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (!m) return null;
  return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

export interface ImportRow {
  line: number;
  status: 'ok' | 'error' | 'duplicate';
  errors: string[];
  values: Record<string, string>;
  duplicateOf?: string[];
}

export async function previewImport(db: Db, input: StudentImportInput) {
  const table = parseCsv(input.csv);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const missing = COLUMNS.filter((c) => c !== 'email' && c !== 'phone' && !header.includes(c));
  if (missing.length) throw badRequest('missing_columns', `Missing columns: ${missing.join(', ')}. Expected: ${COLUMNS.join(', ')}`);
  const campuses = await many<{ id: string; name: string }>(db, `SELECT id, name FROM campuses`);
  const byName = new Map(campuses.map((c) => [c.name.toLowerCase(), c.id]));
  const seen = new Map<string, number>();
  const rows: ImportRow[] = [];
  for (const [i, cells] of table.slice(1).entries()) {
    const values = Object.fromEntries(header.map((h, j) => [h, (cells[j] ?? '').trim()]));
    const errors: string[] = [];
    const dob = normalizeDate(values.date_of_birth ?? '');
    if (!dob) errors.push('date_of_birth: use YYYY-MM-DD or DD.MM.YYYY');
    const campusId = byName.get((values.campus ?? '').toLowerCase());
    if (!campusId) errors.push(`campus: unknown "${values.campus ?? ''}" (known: ${campuses.map((c) => c.name).join(', ')})`);
    const parsed = CreateStudentInput.safeParse({
      firstName: values.first_name, lastName: values.last_name, dateOfBirth: dob ?? '', email: values.email || undefined,
      phone: values.phone || undefined, campusId: campusId ?? '00000000-0000-0000-0000-000000000000',
    });
    if (!parsed.success) {
      for (const [field, msgs] of Object.entries(parsed.error.flatten().fieldErrors)) {
        if (field === 'dateOfBirth' || field === 'campusId') continue;
        errors.push(`${field}: ${(msgs as string[]).join(', ')}`);
      }
    }
    const line = i + 2;
    const fileKey = `${(values.first_name ?? '').toLowerCase()}|${(values.last_name ?? '').toLowerCase()}|${dob}`;
    if (!errors.length && seen.has(fileKey)) errors.push(`duplicate of line ${seen.get(fileKey)} in this file`);
    seen.set(fileKey, line);
    let duplicateOf: string[] | undefined;
    if (!errors.length && parsed.success) {
      const d = await findDuplicates(db, parsed.data);
      if (d.length) duplicateOf = d.map((x) => x.studentNumber);
    }
    rows.push({ line, status: errors.length ? 'error' : duplicateOf ? 'duplicate' : 'ok', errors, values: { ...values, date_of_birth: dob ?? values.date_of_birth ?? '' }, duplicateOf });
  }
  const errorRows = rows.filter((r) => r.status === 'error');
  return {
    total: rows.length,
    ok: rows.filter((r) => r.status === 'ok').length,
    duplicates: rows.filter((r) => r.status === 'duplicate').length,
    errors: errorRows.length,
    rows,
    /** Download this, fix the rows and import again. */
    errorCsv: errorRows.length ? toCsv([[...COLUMNS, 'line', 'errors'], ...errorRows.map((r) => [...COLUMNS.map((c) => r.values[c]), r.line, r.errors.join('; ')])]) : null,
  };
}

/** Creates the valid rows (and duplicates only if asked) in one transaction. Error rows are never imported. */
export async function commitImport(db: Db, p: Principal, input: StudentImportInput) {
  const preview = await previewImport(db, input);
  const campuses = new Map((await many<{ id: string; name: string }>(db, `SELECT id, name FROM campuses`)).map((c) => [c.name.toLowerCase(), c.id]));
  let created = 0;
  for (const r of preview.rows) {
    if (r.status === 'error' || (r.status === 'duplicate' && !input.includeDuplicates)) continue;
    const res = await createStudent(db, p, {
      firstName: r.values.first_name!, lastName: r.values.last_name!, dateOfBirth: r.values.date_of_birth!,
      email: r.values.email || undefined, phone: r.values.phone || undefined, campusId: campuses.get(r.values.campus!.toLowerCase())!,
      confirmDuplicate: r.status === 'duplicate',
    });
    if ('student' in res) created++;
  }
  await audit(db, p.orgId, p.userId, 'students.imported', 'import', new Date().toISOString(), { created, errors: preview.errors, duplicates: preview.duplicates });
  return { created, skippedErrors: preview.errors, skippedDuplicates: input.includeDuplicates ? 0 : preview.duplicates, errorCsv: preview.errorCsv };
}
