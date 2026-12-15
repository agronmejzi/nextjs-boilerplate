/**
 * DEF-03: from a blank institution to a working enrollment without SQL. DEF-17: privileged roles of a new (non-demo)
 * institution must enroll two-factor sign-in, with an administrator reset for a lost authenticator.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';
import { stepOf, totpAt } from '../src/mfa';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

type R = { status: number; body: any };
const PASSWORD = 'a-long-pilot-password';

function client(token: string | null) {
  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown): Promise<R> => {
    const res = await ctx.app.inject({ method, url, payload: payload as object, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b: unknown = {}) => call('POST', u, b), put: (u: string, b: unknown) => call('PUT', u, b) };
}

/** Reads the newest invitation link for an email from the (sandbox) outbox, as the person's mailbox would. */
async function acceptInvitation(orgId: string, email: string) {
  const url = await ctx.database.withTenant({ orgId, userId: null }, async (db) => (await db.query(
    `SELECT o.payload->>'url' AS url FROM outbox o JOIN users u ON u.id = (o.payload->>'userId')::uuid
     WHERE o.event_type = 'invitation' AND lower(u.email) = lower($1) ORDER BY o.created_at DESC LIMIT 1`, [email])).rows[0]?.url as string);
  expect(url).toBeTruthy();
  const token = new URL(url).searchParams.get('token')!;
  expect((await client(null).post('/v1/auth/set-password', { token, password: PASSWORD })).status).toBe(200);
}

async function signIn(email: string, mfaSecret?: string) {
  const r = await client(null).post('/v1/auth/login', { email, password: PASSWORD });
  expect(r.status).toBe(200);
  if (r.body.mfaRequired) {
    ctx.clock.advanceMinutes(0.5);
    expect((await client(r.body.token).post('/v1/auth/mfa/verify', { code: totpAt(mfaSecret!, stepOf(ctx.clock.now())) })).status).toBe(200);
  }
  return client(r.body.token);
}

/** Enrolls two-factor sign-in the way the security page does; returns the secret (the person's authenticator app). */
async function enrollMfa(c: ReturnType<typeof client>) {
  const e = await c.post('/v1/auth/mfa/enroll');
  expect(e.status).toBe(200);
  ctx.clock.advanceMinutes(0.5);
  expect((await c.post('/v1/auth/mfa/activate', { code: totpAt(e.body.secret, stepOf(ctx.clock.now())) })).status).toBe(200);
  return e.body.secret as string;
}

describe('DEF-03 school setup from a blank institution', () => {
  it('creates campuses, rooms, programs, groups and staff, and enrolls a student without SQL', async () => {
    const owner = await ctx.as('owner@platform.test');
    const onboard = await owner.post('/v1/platform/organizations', {
      slug: 'akademia-pilot', name: 'Akademia Pilot', code: 'AKP', campusName: 'Gjilan', adminEmail: 'drejtori@akademia-pilot.test', adminName: 'Drejtori Pilot',
    });
    expect(onboard.status).toBe(201);
    const orgId = onboard.body.id as string;

    await acceptInvitation(orgId, 'drejtori@akademia-pilot.test');
    let admin = await signIn('drejtori@akademia-pilot.test');
    // DEF-17: a new institution requires two-factor sign-in for its administrator before any data.
    const blocked = await admin.get('/v1/setup/structure');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('mfa_enrollment_required');
    const adminSecret = await enrollMfa(admin);
    admin = await signIn('drejtori@akademia-pilot.test', adminSecret);

    // Campuses (the onboarding one plus two), with duplicate and validation checks.
    const start = (await admin.get('/v1/setup/structure')).body;
    expect(start.campuses.map((c: any) => c.name)).toEqual(['Gjilan']);
    const gjilan = start.campuses[0].id as string;
    const ferizaj = (await admin.post('/v1/setup/campuses', { name: 'Ferizaj' })).body.id as string;
    const peja = (await admin.post('/v1/setup/campuses', { name: 'Pejë' })).body.id as string;
    expect((await admin.post('/v1/setup/campuses', { name: 'ferizaj' })).body.error.code).toBe('duplicate_name');
    expect((await admin.post('/v1/setup/campuses', { name: '' })).status).toBe(400);
    expect((await admin.post('/v1/setup/campuses', { name: 'X', timezone: 'Mars/Olympus' })).body.error.code).toBe('invalid_timezone');

    // Rooms per campus.
    const room = async (campusId: string, name: string, capacity: number) => (await admin.post('/v1/setup/rooms', { campusId, name, capacity })).body.id as string;
    await room(gjilan, 'Salla 1', 16);
    await room(ferizaj, 'Salla 1', 12);
    await room(peja, 'Laboratori', 20);
    expect((await admin.post('/v1/setup/rooms', { campusId: gjilan, name: 'salla 1', capacity: 10 })).body.error.code).toBe('duplicate_name');
    expect((await admin.post('/v1/setup/rooms', { campusId: gjilan, name: 'Salla 0', capacity: 0 })).status).toBe(400);

    // Programs and groups; a group bigger than every room is created with a warning.
    const py = (await admin.post('/v1/setup/programs', { code: 'py', name: 'Python' })).body;
    expect(py.code).toBe('PY');
    expect((await admin.post('/v1/setup/programs', { code: 'PY', name: 'Python 2' })).body.error.code).toBe('duplicate_code');
    const small = (await admin.post('/v1/setup/groups', { programId: py.id, campusId: gjilan, name: 'Python A', capacity: 1, feeCents: 20000 })).body;
    expect(small.warnings).toEqual([]);
    const big = (await admin.post('/v1/setup/groups', { programId: py.id, campusId: ferizaj, name: 'Python F', capacity: 30, feeCents: 20000 })).body;
    expect(big.warnings).toEqual([{ code: 'no_room_for_capacity', largestRoom: 12 }]);

    // Staff invitations with roles and campus assignments.
    expect((await admin.post('/v1/setup/staff', { email: 'menaxheri@akademia-pilot.test', fullName: 'Menaxheri', roles: ['manager'] })).body.error.code).toBe('campus_required');
    const mgr = await admin.post('/v1/setup/staff', { email: 'menaxheri@akademia-pilot.test', fullName: 'Menaxheri Ferizaj', roles: ['manager'], campusIds: [ferizaj] });
    expect(mgr.status).toBe(201);
    expect(mgr.body.invitationSent).toBe(true);
    const again = await admin.post('/v1/setup/staff', { email: 'menaxheri@akademia-pilot.test', fullName: 'Menaxheri Ferizaj', roles: ['manager'], campusIds: [ferizaj] });
    expect(again.body.error.code).toBe('already_member');
    const teacher = await admin.post('/v1/setup/staff', { email: 'mesuesi@akademia-pilot.test', fullName: 'Mësuesi Pilot', roles: ['teacher'], campusIds: [gjilan] });
    expect(teacher.body.teacherId).toBeTruthy();
    expect((await admin.post('/v1/setup/staff', { email: 'financa@akademia-pilot.test', fullName: 'Financa', roles: ['finance'], allCampuses: true })).status).toBe(201);
    const staff = (await admin.get('/v1/setup/structure')).body.staff;
    expect(staff.map((s: any) => s.fullName).sort()).toEqual(['Drejtori Pilot', 'Financa', 'Menaxheri Ferizaj', 'Mësuesi Pilot']);

    // A working enrollment path: student, enrollment with invoice, then the full group refuses the next one.
    const s1 = (await admin.post('/v1/students', { firstName: 'Ana', lastName: 'Pilot', dateOfBirth: '2010-05-05', campusId: gjilan })).body.id;
    const s2 = (await admin.post('/v1/students', { firstName: 'Bora', lastName: 'Pilot', dateOfBirth: '2010-06-06', campusId: gjilan })).body.id;
    const e1 = await admin.post(`/v1/students/${s1}/enrollments`, { groupId: small.id, startDate: '2027-01-11', installments: 2 });
    expect(e1.status).toBe(201);
    expect(e1.body.invoiceId).toBeTruthy();
    const e2 = await admin.post(`/v1/students/${s2}/enrollments`, { groupId: small.id, startDate: '2027-01-11' });
    expect(e2.status).toBe(409);

    // The teacher sets a password and signs in (no second factor needed for teachers).
    await acceptInvitation(orgId, 'mesuesi@akademia-pilot.test');
    const t = await signIn('mesuesi@akademia-pilot.test');
    expect((await t.post('/v1/setup/campuses', { name: 'Nuk lejohet' })).status).toBe(403);

    // The Ferizaj manager must enroll MFA too and then sees only Ferizaj (no students there yet).
    await acceptInvitation(orgId, 'menaxheri@akademia-pilot.test');
    let m = await signIn('menaxheri@akademia-pilot.test');
    expect((await m.get('/v1/students')).body.error.code).toBe('mfa_enrollment_required');
    const mSecret = await enrollMfa(m);
    m = await signIn('menaxheri@akademia-pilot.test', mSecret);
    const list = (await m.get('/v1/students')).body;
    expect((Array.isArray(list) ? list : list.items)).toEqual([]);

    // Lost authenticator: the administrator resets it; the manager's sessions end and enrollment starts again.
    const mgrUser = staff.find((s: any) => s.fullName === 'Menaxheri Ferizaj').userId;
    expect((await admin.post(`/v1/setup/staff/${mgrUser}/mfa-reset`)).status).toBe(200);
    expect((await m.get('/v1/students')).status).toBe(401);
    const m2 = await signIn('menaxheri@akademia-pilot.test');
    expect((await m2.get('/v1/students')).body.error.code).toBe('mfa_enrollment_required');
    // Campus reassignment by the administrator.
    expect((await admin.put(`/v1/setup/staff/${mgrUser}/campuses`, { campusIds: [ferizaj, gjilan], allCampuses: false })).status).toBe(200);
  });

  it('refuses setup changes from non-administrators', async () => {
    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.post('/v1/setup/campuses', { name: 'Gjakovë' })).status).toBe(403);
    expect((await manager.get('/v1/setup/structure')).status).toBe(403);
  });
});
