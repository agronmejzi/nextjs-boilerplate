/**
 * Certificates and diplomas (requirement 39): serial numbers with a check character, template text with
 * placeholders, and the API contract. Verification links carry an unguessable token made by the API.
 */
import { z } from 'zod';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Check character over the serial's letters and digits (weighted sum mod 36), so typos are caught. */
export function serialCheck(body: string): string {
  let sum = 0;
  const chars = body.toUpperCase().replace(/[^0-9A-Z]/g, '');
  for (let i = 0; i < chars.length; i++) sum += ALPHABET.indexOf(chars[i]!) * (i + 1);
  return ALPHABET[sum % 36]!;
}
export function formatSerial(prefix: string, year: number, seq: number): string {
  const body = `${prefix.toUpperCase()}-${year}-${String(seq).padStart(6, '0')}`;
  return `${body}-${serialCheck(body)}`;
}
export function isValidSerial(serial: string): boolean {
  const m = /^(.+)-([0-9A-Z])$/.exec(serial.trim().toUpperCase());
  return !!m && serialCheck(m[1]!) === m[2];
}

export const CERT_PLACEHOLDERS = ['student', 'program', 'group', 'issued', 'expires', 'school', 'hours'] as const;
/** Replaces {{name}} placeholders; unknown ones are left visible so staff notice them in the preview. */
export function renderCertificateText(template: string, values: Partial<Record<(typeof CERT_PLACEHOLDERS)[number], string>>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => (values as Record<string, string | undefined>)[k] ?? all);
}

/** "Dren Berisha" -> "Dren B." for public pages that show the minimum. */
export function maskName(full: string): string {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts.slice(1).map((p) => `${p[0]}.`).join(' ')}`;
}

/** Months later, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonthsIso(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

const signatory = z.object({ name: z.string().trim().min(1).max(100), role: z.string().trim().min(1).max(100) });
export const CertificateTemplateInput = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['certificate', 'diploma']),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(1500),
  signatories: z.array(signatory).min(1).max(3),
  validityMonths: z.number().int().min(1).max(240).nullable().default(null),
  programId: z.string().uuid().nullable().default(null),
  active: z.boolean().default(true),
});
export type CertificateTemplateInputT = z.infer<typeof CertificateTemplateInput>;

export const IssueCertificatesInput = z.object({
  templateId: z.string().uuid(),
  /** Either named students, or everyone with an active or completed enrollment in the group. */
  studentIds: z.array(z.string().uuid()).max(500).default([]),
  groupId: z.string().uuid().nullable().default(null),
  issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hours: z.string().trim().max(20).optional(),
}).refine((x) => x.studentIds.length > 0 || x.groupId, { message: 'Choose students or a group' });

export const RevokeCertificateInput = z.object({ reason: z.string().trim().min(3).max(500) });
export const RenewCertificateInput = z.object({ issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
export const CertificateSettingsInput = z.object({
  prefix: z.string().trim().regex(/^[A-Z0-9]{2,8}$/),
  brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  publicName: z.enum(['masked', 'full']),
});

export interface CertificateRow {
  id: string; serial: string; kind: 'certificate' | 'diploma'; title: string; holderName: string; studentId: string;
  groupName: string | null; programName: string | null; issuedOn: string; expiresOn: string | null;
  status: 'valid' | 'revoked' | 'superseded'; expired: boolean; revokedReason: string | null; renewedFromId: string | null;
  supersededById: string | null; verifyUrl: string; templateName: string;
}
export interface PublicCertificate {
  valid: boolean;
  status: 'valid' | 'revoked' | 'superseded' | 'expired';
  serial: string; kind: 'certificate' | 'diploma'; title: string; holder: string; school: string;
  issuedOn: string; expiresOn: string | null;
}
