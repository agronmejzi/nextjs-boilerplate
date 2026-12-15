/** School setup from a blank institution (DEF-03): campuses, rooms, programs, groups and staff invitations. */
import { z } from 'zod';

const name = z.string().trim().min(1).max(120);
const id = z.string().uuid();

export const CampusInput = z.object({ name, timezone: z.string().trim().min(3).max(60).default('Europe/Belgrade') });
export const RoomInput = z.object({
  campusId: id,
  name,
  capacity: z.number().int().min(1).max(500),
  equipment: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});
export const ProgramInput = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,12}$/), name });
export const GroupInput = z.object({
  programId: id,
  campusId: id,
  name,
  capacity: z.number().int().min(1).max(500),
  feeCents: z.number().int().min(0).max(100_000_000),
  sessionsPerWeek: z.number().int().min(1).max(6).default(1),
  sessionMinutes: z.number().int().min(30).max(360).default(120),
});
export const STAFF_ROLES = ['org_admin', 'manager', 'teacher', 'finance'] as const;
export const StaffInvitationInput = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  fullName: name,
  roles: z.array(z.enum(STAFF_ROLES)).min(1).max(4),
  /** First campus is the main one. Required for managers and finance unless allCampuses. */
  campusIds: z.array(id).max(20).default([]),
  allCampuses: z.boolean().default(false),
});
export const StaffCampusesInput = z.object({ campusIds: z.array(id).max(20), allCampuses: z.boolean() });
export const OrgSecurityInput = z.object({ requireMfaPrivileged: z.boolean() });

export type CampusInputT = z.infer<typeof CampusInput>;
export type RoomInputT = z.infer<typeof RoomInput>;
export type ProgramInputT = z.infer<typeof ProgramInput>;
export type GroupInputT = z.infer<typeof GroupInput>;
export type StaffInvitationInputT = z.infer<typeof StaffInvitationInput>;
