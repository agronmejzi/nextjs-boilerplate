/**
 * Career center (requirement 45). Employers are verified by the school before they can publish; they see only what a
 * student chose to send with an application (a snapshot), never the student record. Applications of students under 18
 * wait for a guardian's consent before the employer sees anything.
 */
import { z } from 'zod';
import { ADULT_AGE } from './enrollment';

export const VACANCY_KINDS = ['job', 'internship'] as const;
export const CAREER_APPLICATION_STATUSES = ['awaiting_guardian', 'consent_declined', 'submitted', 'reviewing', 'interview', 'offered', 'hired', 'rejected', 'withdrawn'] as const;
export type CareerApplicationStatus = (typeof CAREER_APPLICATION_STATUSES)[number];
/** Statuses an employer may set, and from which statuses. */
export const EMPLOYER_TRANSITIONS: Record<string, readonly CareerApplicationStatus[]> = {
  submitted: ['reviewing', 'interview', 'rejected'],
  reviewing: ['interview', 'offered', 'rejected'],
  interview: ['offered', 'rejected'],
  offered: ['hired', 'rejected'],
};
/** Statuses the employer can see at all. */
export const EMPLOYER_VISIBLE: readonly CareerApplicationStatus[] = ['submitted', 'reviewing', 'interview', 'offered', 'hired', 'rejected', 'withdrawn'];

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const skill = z.string().trim().min(1).max(40);

export const EmployerInput = z.object({
  name: z.string().trim().min(2).max(120), registrationNo: z.string().trim().min(3).max(40), sector: z.string().trim().min(2).max(80),
  website: z.string().trim().url().max(200).optional(), description: z.string().trim().max(2000).default(''),
  contactName: z.string().trim().min(2).max(120), contactEmail: z.string().trim().toLowerCase().email().max(200),
});
export const EmployerVerifyInput = z.object({ note: z.string().trim().min(5).max(500) });
export const EmployerSuspendInput = z.object({ reason: z.string().trim().min(5).max(500) });
export const VacancyInput = z.object({
  kind: z.enum(VACANCY_KINDS), title: z.string().trim().min(3).max(120), description: z.string().trim().min(10).max(5000),
  location: z.string().trim().min(2).max(120), skills: z.array(skill).max(20).default([]),
  minAge: z.number().int().min(15).max(21).default(ADULT_AGE), closesOn: isoDate,
  paid: z.boolean().default(true), hoursPerWeek: z.number().int().min(1).max(48).optional(),
});
export const ProfileInput = z.object({
  headline: z.string().trim().max(120).default(''), summary: z.string().trim().max(2000).default(''),
  skills: z.array(skill).max(30).default([]), languages: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
  experience: z.array(z.object({ title: z.string().trim().min(2).max(120), organization: z.string().trim().min(2).max(120), from: z.string().max(20), to: z.string().max(20).default('') })).max(15).default([]),
  contactEmail: z.string().trim().toLowerCase().email().max(200).optional(),
});
export const ApplyInput = z.object({ coverNote: z.string().trim().max(2000).default(''), credentialIds: z.array(uuid).max(10).default([]) });
export const ConsentInput = z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(500).optional() });
export const EmployerStatusInput = z.object({
  status: z.enum(['reviewing', 'interview', 'offered', 'hired', 'rejected']), note: z.string().trim().max(1000).optional(), startDate: isoDate.optional(),
}).refine((v) => v.status !== 'hired' || v.startDate, 'startDate required when hired');

export type ProfileInputT = z.infer<typeof ProfileInput>;

const norm = (s: string) => s.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
/** Share of the vacancy's skills the student lists, 0-100 (100 when the vacancy lists none). */
export function matchScore(required: readonly string[], have: readonly string[]): { score: number; matched: string[]; missing: string[] } {
  if (!required.length) return { score: 100, matched: [], missing: [] };
  const mine = new Set(have.map(norm));
  const matched = required.filter((r) => mine.has(norm(r)));
  return { score: Math.round((matched.length / required.length) * 100), matched, missing: required.filter((r) => !mine.has(norm(r))) };
}

export interface CareerSnapshot {
  name: string; minor: boolean; headline: string; summary: string; skills: string[]; languages: string[];
  experience: { title: string; organization: string; from: string; to: string }[]; contactEmail: string | null;
  credentials: { serial: string; title: string; issuedOn: string; verifyUrl: string }[]; coverNote: string;
}
