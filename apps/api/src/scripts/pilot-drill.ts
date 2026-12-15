/**
 * V2.1 pilot drill (Phase D): builds a synthetic school at pilot scale through the real HTTP API, from a blank
 * institution, and reconciles the results. Run against a disposable database and API, never against real data:
 *
 *   API_URL=http://localhost:4100 OWNER_DB_URL=postgres://owner@localhost/edu_audit OWNER_TOTP_SECRET=... \
 *     npx tsx src/scripts/pilot-drill.ts /tmp/pilot.json
 *
 * The owner database connection is used only as the sandbox "mailbox" (invitation links in the outbox) and for
 * read-only counts; every change goes through the API. Prints no passwords, tokens or secrets.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { stepOf, totpAt } from '../mfa';

const API = process.env.API_URL ?? 'http://localhost:4100';
const OUT = process.argv[2] ?? '/tmp/pilot-drill.json';
const PASSWORD = `pilot-${randomUUID()}`; // synthetic users only; never printed
const owner = new pg.Client({ connectionString: process.env.OWNER_DB_URL });
const report: Record<string, unknown> = { api: API, startedAt: new Date().toISOString(), steps: [] as unknown[] };
const steps = report.steps as { step: string; ok: boolean; ms: number; detail?: unknown }[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = () => `pilot-${randomUUID()}`;

type R = { status: number; body: any };
async function call(token: string | null, method: string, path: string, body?: unknown): Promise<R> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (res.status === 429 && attempt < 6) { await sleep(15_000); continue; } // login limit: wait like a person
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
}
const client = (token: string) => ({
  get: (p: string) => call(token, 'GET', p), post: (p: string, b: unknown = {}) => call(token, 'POST', p, b), put: (p: string, b: unknown) => call(token, 'PUT', p, b),
});
type C = ReturnType<typeof client>;
function must(r: R, status: number | number[], what: string) {
  const ok = Array.isArray(status) ? status.includes(r.status) : r.status === status;
  if (!ok) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
}
async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ step: name, ok: true, ms: Date.now() - t0, detail });
    console.log(`✓ ${name} (${Date.now() - t0} ms)`);
    return detail;
  } catch (e) {
    steps.push({ step: name, ok: false, ms: Date.now() - t0, detail: e instanceof Error ? e.message : String(e) });
    console.log(`✗ ${name}: ${e instanceof Error ? e.message : e}`);
    return undefined;
  }
}

// TOTP codes are single use: wait for a fresh 30-second step each time, as a person would.
let lastStep = 0;
async function code(secret: string) {
  while (stepOf(new Date()) <= lastStep) await sleep(1000);
  lastStep = stepOf(new Date());
  return totpAt(secret, lastStep);
}
async function login(email: string, password: string, mfaSecret?: string): Promise<C> {
  const r = must(await call(null, 'POST', '/v1/auth/login', { email, password }), 200, `login ${email}`);
  if (r.mfaRequired) must(await call(r.token, 'POST', '/v1/auth/mfa/verify', { code: await code(mfaSecret!) }), 200, `mfa ${email}`);
  return client(r.token);
}
async function acceptInvitation(email: string) {
  const row = (await owner.query(`SELECT o.payload->>'url' AS url FROM outbox o JOIN users u ON u.id = (o.payload->>'userId')::uuid
     WHERE o.event_type = 'invitation' AND lower(u.email) = lower($1) ORDER BY o.created_at DESC LIMIT 1`, [email])).rows[0];
  if (!row?.url) throw new Error(`no invitation for ${email}`);
  must(await call(null, 'POST', '/v1/auth/set-password', { token: new URL(row.url).searchParams.get('token'), password: PASSWORD }), 200, `set password ${email}`);
}
/** Signs in a privileged user of a new school: enrolls an authenticator, then signs in again with a code. */
async function privilegedLogin(email: string) {
  await acceptInvitation(email);
  const first = await login(email, PASSWORD);
  const e = must(await first.post('/v1/auth/mfa/enroll'), 200, 'mfa enroll');
  must(await first.post('/v1/auth/mfa/activate', { code: await code(e.secret) }), 200, 'mfa activate');
  return login(email, PASSWORD, e.secret);
}

const SLUG = `pilot-${Date.now().toString(36)}`;
const mail = (who: string) => `${who}@${SLUG}.example`;
const todayLocal = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(new Date());
const hmLocal = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const isoDow = (d: string) => { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; };

await owner.connect();
const ownerC = await login('owner@platform.test', 'Demo1234!', process.env.OWNER_TOTP_SECRET);

const org = await step('1. Onboard a blank institution (Business plan trial)', async () => {
  const o = must(await ownerC.post('/v1/platform/organizations', { slug: SLUG, name: 'Akademia Pilot V2.1', code: 'APV', campusName: 'Prishtinë', adminEmail: mail('drejtori'), adminName: 'Drejtori Pilot', planCode: 'business' }), 201, 'onboard');
  return { orgId: o.id as string };
});
const admin = await privilegedLogin(mail('drejtori'));

const C: string[] = [];
const rooms: { id: string; campus: number }[] = [];
await step('2. 3 campuses and 15 rooms (School structure API)', async () => {
  C.push(must(await admin.get('/v1/setup/structure'), 200, 'structure').campuses[0].id);
  for (const n of ['Prizren', 'Ferizaj']) C.push(must(await admin.post('/v1/setup/campuses', { name: n }), 201, 'campus').id);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 5; r++) {
    rooms.push({ id: must(await admin.post('/v1/setup/rooms', { campusId: C[c], name: `Salla ${r + 1}`, capacity: 14 + r }), 201, 'room').id, campus: c });
  }
  return { campuses: C.length, rooms: rooms.length };
});

const programs: string[] = [];
await step('3. 20 programs', async () => {
  for (let i = 0; i < 20; i++) programs.push(must(await admin.post('/v1/setup/programs', { code: `P${String(i + 1).padStart(2, '0')}`, name: `Programi ${i + 1}` }), 201, 'program').id);
  return { programs: programs.length };
});

const teachers: { id: string; userId?: string; email: string; campus: number }[] = [];
await step('4. 30 teachers invited with campus, qualifications and a rate', async () => {
  for (let j = 0; j < 30; j++) {
    const campus = j % 3;
    const r = must(await admin.post('/v1/setup/staff', { email: mail(`mesuesi${j}`), fullName: `Mësuesi ${j + 1}`, roles: ['teacher'], campusIds: [C[campus]] }), 201, 'teacher');
    teachers.push({ id: r.teacherId, email: mail(`mesuesi${j}`), campus });
  }
  const staff = must(await admin.get('/v1/setup/structure'), 200, 'structure').staff as any[];
  for (const t of teachers) t.userId = staff.find((s) => s.email?.toLowerCase() === t.email || s.fullName === `Mësuesi ${teachers.indexOf(t) + 1}`)?.userId;
  for (let j = 0; j < 30; j++) {
    const progs = [j % 20, (j + 7) % 20, (j + 13) % 20].map((i) => programs[i]);
    must(await admin.put(`/v1/teachers/${teachers[j]!.id}/scheduling`, { availability: [], maxWeeklyMinutes: 900, avoidWeekdays: [], programIds: progs }), 200, 'teacher scheduling');
    must(await admin.post('/v1/compensation/rates', { teacherId: teachers[j]!.id, basis: 'per_60_min', rateCents: 1200 + 50 * (j % 5), effectiveFrom: '2026-12-01' }), 201, 'rate');
  }
  return { teachers: teachers.length, withUserId: teachers.filter((t) => t.userId).length };
});

const groups: { id: string; campus: number; program: number }[] = [];
await step('5. 40 groups (capacity 13, fee 300 €), 2 classes x 90 min per week', async () => {
  for (let g = 0; g < 40; g++) {
    const campus = g % 3, program = g % 20;
    const r = must(await admin.post('/v1/setup/groups', { programId: programs[program], campusId: C[campus], name: `Grupi ${g + 1}`, capacity: 13, feeCents: 30000 }), 201, 'group');
    groups.push({ id: r.id, campus, program });
    must(await admin.put(`/v1/groups/${r.id}/scheduling`, { sessionsPerWeek: 2, sessionMinutes: 90, requiredEquipment: [], preferredWindows: [], teacherId: null }), 200, 'group scheduling');
  }
  return { groups: groups.length, seatsPerCampus: [0, 1, 2].map((c) => groups.filter((g) => g.campus === c).length * 13) };
});

const students: { id: string; campus: number; invoiceId?: string }[] = [];
await step('6. 500 students created and enrolled (3 installments each)', async () => {
  const t0 = Date.now();
  for (let i = 0; i < 500; i++) {
    const campus = i % 3;
    const r = must(await admin.post('/v1/students', { firstName: `Nxënësi${i + 1}`, lastName: `Pilot${String(i + 1).padStart(3, '0')}`, dateOfBirth: `20${String(5 + (i % 10)).padStart(2, '0')}-0${1 + (i % 9)}-1${i % 10}`, campusId: C[campus] }), 201, 'student');
    students.push({ id: r.id, campus });
  }
  const createMs = Date.now() - t0;
  const slot = new Map<number, number>();
  let full = 0;
  for (const s of students) {
    const mine = groups.filter((g) => g.campus === s.campus);
    for (;;) {
      const n = slot.get(s.campus) ?? 0;
      const g = mine[Math.floor(n / 13) % mine.length]!;
      slot.set(s.campus, n + 1);
      const r = await admin.post(`/v1/students/${s.id}/enrollments`, { groupId: g.id, startDate: '2027-01-11', installments: 3 });
      if (r.status === 201) { s.invoiceId = r.body.invoiceId; break; }
      if (r.body?.error?.code === 'group_full') { full++; continue; }
      throw new Error(`enroll: ${r.status} ${JSON.stringify(r.body)}`);
    }
  }
  // Capacity: the 14th student in a full group is refused.
  const extra = must(await admin.post('/v1/students', { firstName: 'Teprica', lastName: 'Pilot', dateOfBirth: '2010-01-01', campusId: C[0] }), 201, 'extra').id;
  const refused = await admin.post(`/v1/students/${extra}/enrollments`, { groupId: groups[0]!.id, startDate: '2027-01-11' });
  return { students: students.length, enrolled: students.filter((s) => s.invoiceId).length, createMs, perStudentMs: Math.round(createMs / 500), fullGroupRefusal: refused.body?.error?.code };
});

await step('7. Every student reachable exactly once through pagination; search; manager sees one campus', async () => {
  const ids = new Set<string>();
  let total = 0, pages = 0;
  for (let page = 1; ; page++) {
    const r = must(await admin.get(`/v1/students?page=${page}&pageSize=200`), 200, 'page');
    total = r.total; pages = r.pages;
    for (const s of r.items) { if (ids.has(s.id)) throw new Error(`duplicate ${s.id}`); ids.add(s.id); }
    if (page >= r.pages) break;
  }
  const search = must(await admin.get('/v1/students?page=1&pageSize=10&q=Pilot250'), 200, 'search');
  must(await admin.post('/v1/setup/staff', { email: mail('menaxheri'), fullName: 'Menaxheri Prizren', roles: ['manager'], campusIds: [C[1]] }), 201, 'manager');
  const mgr = await privilegedLogin(mail('menaxheri'));
  const mine = must(await mgr.get('/v1/students?page=1&pageSize=200'), 200, 'manager list');
  const campusOk = (mine.items as any[]).every((s) => s.campusId === C[1] || s.campusName === 'Prizren');
  return { total, pages, unique: ids.size, searchHits: search.total, managerTotal: mine.total, expectedPrizren: students.filter((s) => s.campus === 1).length, managerOnlyPrizren: campusOk };
});

const finance = await step('8. Finance records first installments for 250 students; balances reconcile', async () => {
  must(await admin.post('/v1/setup/staff', { email: mail('financa'), fullName: 'Financa Pilot', roles: ['finance'], allCampuses: true }), 201, 'finance');
  const fin = await privilegedLogin(mail('financa'));
  let paid = 0;
  for (let i = 0; i < students.length; i += 2) {
    must(await fin.post('/v1/payments', { invoiceId: students[i]!.invoiceId, amountCents: 10000, method: i % 4 ? 'cash' : 'bank_transfer', receivedOn: todayLocal(), idempotencyKey: key() }), 201, 'payment');
    paid++;
  }
  // A retried payment with the same key is recorded once.
  const k = key();
  const a = await fin.post('/v1/payments', { invoiceId: students[1]!.invoiceId, amountCents: 5000, method: 'cash', receivedOn: todayLocal(), idempotencyKey: k });
  const b = await fin.post('/v1/payments', { invoiceId: students[1]!.invoiceId, amountCents: 5000, method: 'cash', receivedOn: todayLocal(), idempotencyKey: k });
  const ov = must(await fin.get('/v1/finance/overview'), 200, 'overview').students;
  const expected = { billedCents: 500 * 30000, paidCents: paid * 10000 + 5000, outstandingCents: 500 * 30000 - paid * 10000 - 5000 };
  const db = (await owner.query(`SELECT (SELECT sum(total_cents) FROM invoices WHERE org_id = $1)::bigint AS billed,
      (SELECT sum(amount_cents) FROM payments WHERE org_id = $1)::bigint AS paid, (SELECT count(*) FROM invoice_installments i JOIN invoices v ON v.id = i.invoice_id WHERE v.org_id = $1)::int AS installments`, [org!.orgId])).rows[0];
  return { payments: paid, retrySameKey: [a.status, b.status], overview: { billedCents: Number(ov.billedCents), paidCents: Number(ov.paidCents), outstandingCents: Number(ov.outstandingCents) }, expected, database: db,
    reconciled: Number(ov.billedCents) === expected.billedCents && Number(ov.paidCents) === expected.paidCents && Number(ov.outstandingCents) === expected.outstandingCents && Number(db.billed) === expected.billedCents && Number(db.paid) === expected.paidCents };
});
void finance;

// Teachers who will act in person: T0 (leave before generation), T1 (leave after publication), T2 (substitute).
const tLogin: Record<number, C> = {};
const draftIds: Record<string, string> = {};
await step('9. Approved leave before generation (teacher 1, 18-22.01.2027), feasible timetable for 40 groups', async () => {
  for (const j of [0, 1, 2]) { await acceptInvitation(teachers[j]!.email); tLogin[j] = await login(teachers[j]!.email, PASSWORD); }
  const types = Object.fromEntries((must(await admin.get('/v1/leave-types'), 200, 'types') as any[]).map((t) => [t.code, t.id]));
  for (const j of [0, 1]) must(await admin.post('/v1/leave-ledger', { userId: teachers[j]!.userId, leaveTypeId: types.annual, year: 2027, kind: 'entitlement', days: 20, note: 'Pilot 2027' }), [200, 201], 'entitlement');
  const lr = must(await tLogin[0]!.post('/v1/leave-requests', { leaveTypeId: types.annual, startDate: '2027-01-18', endDate: '2027-01-22' }), 201, 'leave');
  for (const p of lr.parts) must(await admin.post(`/v1/leave-requests/${p.id}/decision`, { action: 'approve' }), 200, 'approve');
  must(await admin.put('/v1/schedule/generator/settings', { days: [1, 2, 3, 4, 5], dayStart: '08:00', dayEnd: '21:00', travelMinutes: 30 }), 200, 'settings');
  const t0 = Date.now();
  const d = must(await admin.post('/v1/schedule/drafts', { name: 'Pilot janar-mars', groupIds: groups.map((g) => g.id), effectiveFrom: '2027-01-11', effectiveTo: '2027-03-26', timeBudgetMs: 8000, idempotencyKey: key() }), 201, 'draft');
  draftIds.feasible = d.id;
  const t0Placements = d.placements.filter((p: any) => p.teacherId === teachers[0]!.id).length;
  return { ms: Date.now() - t0, placed: d.placements.length, expected: 80, unscheduled: d.unscheduled.length, violations: d.violations.length, leaveListed: d.leave.length, teacherOnLeavePlacements: t0Placements };
});

await step('10. Infeasible timetable: equipment nobody has and a fixed teacher on leave every weekday', async () => {
  const g1 = groups[38]!, g2 = groups[39]!;
  must(await admin.put(`/v1/groups/${g1.id}/scheduling`, { sessionsPerWeek: 2, sessionMinutes: 90, requiredEquipment: ['robotike'], preferredWindows: [], teacherId: null }), 200, 'g1');
  must(await admin.put(`/v1/groups/${g2.id}/scheduling`, { sessionsPerWeek: 2, sessionMinutes: 90, requiredEquipment: [], preferredWindows: [], teacherId: teachers[0]!.id }), 200, 'g2');
  const d = must(await admin.post('/v1/schedule/drafts', { name: 'Pilot e pamundur', groupIds: [g1.id, g2.id], effectiveFrom: '2027-01-11', effectiveTo: '2027-03-26', timeBudgetMs: 2000, idempotencyKey: key() }), 201, 'draft');
  // Restore the two groups for the rest of the drill.
  for (const g of [g1, g2]) must(await admin.put(`/v1/groups/${g.id}/scheduling`, { sessionsPerWeek: 2, sessionMinutes: 90, requiredEquipment: [], preferredWindows: [], teacherId: null }), 200, 'restore');
  must(await admin.post(`/v1/schedule/drafts/${d.id}/discard`), 200, 'discard');
  return { placed: d.placements.length, unscheduled: d.unscheduled.map((u: any) => u.reasons).flat().map((r: string) => r.split(':')[0]).filter((v: string, i: number, a: string[]) => a.indexOf(v) === i) };
});

await step('11. Review, stale check and publish the feasible draft; idempotent retry', async () => {
  const id = draftIds.feasible!;
  const early = await admin.post(`/v1/schedule/drafts/${id}/publish`);
  // The scheduling edits of step 10 were restored, so inputs match again; leave is unchanged.
  const d = must(await admin.get(`/v1/schedule/drafts/${id}`), 200, 'draft');
  must(await admin.post(`/v1/schedule/drafts/${id}/review`), 200, 'review');
  const pub = must(await admin.post(`/v1/schedule/drafts/${id}/publish`), 200, 'publish');
  const k = key();
  const r1 = await admin.post('/v1/schedule/drafts', { name: 'Retry', groupIds: [groups[0]!.id], effectiveFrom: '2027-04-05', effectiveTo: '2027-04-30', timeBudgetMs: 500, idempotencyKey: k });
  const r2 = await admin.post('/v1/schedule/drafts', { name: 'Retry', groupIds: [groups[0]!.id], effectiveFrom: '2027-04-05', effectiveTo: '2027-04-30', timeBudgetMs: 500, idempotencyKey: k });
  if (r1.body?.id) await admin.post(`/v1/schedule/drafts/${r1.body.id}/discard`);
  return { publishBeforeReview: early.body?.error?.code, staleAfterRestore: d.stale, changedInputs: d.changedInputs, published: pub.series?.length ?? pub.created ?? Object.keys(pub), retry: [r1.status, r2.status, r1.body?.id === r2.body?.id] };
});

await step('12. Leave after publication (teacher 2, 01.02.2027) creates substitutions; teacher 3 accepts one', async () => {
  const types = Object.fromEntries((must(await admin.get('/v1/leave-types'), 200, 'types') as any[]).map((t) => [t.code, t.id]));
  const occ = must(await admin.get(`/v1/occurrences?from=2027-02-01&to=2027-02-05`), 200, 'occurrences') as any[];
  const t1Days = [...new Set(occ.filter((o) => o.teacherId === teachers[1]!.id).map((o) => o.localDate ?? o.date))];
  const day = (t1Days.sort()[0] as string | undefined) ?? '2027-02-01';
  const lr = must(await tLogin[1]!.post('/v1/leave-requests', { leaveTypeId: types.annual, startDate: day, endDate: day }), 201, 'leave');
  const impact = must(await admin.get(`/v1/leave-requests/${lr.parts[0].id}/impact`), 200, 'impact');
  for (const p of lr.parts) must(await admin.post(`/v1/leave-requests/${p.id}/decision`, { action: 'approve' }), 200, 'approve');
  const subs = (must(await admin.get('/v1/substitutions'), 200, 'subs') as any[]);
  const open = subs.filter((s) => JSON.stringify(s).includes(teachers[1]!.id));
  const first = open[0] ?? subs[0];
  if (!first) return { leaveDay: day, t1Classes: occ.filter((o) => o.teacherId === teachers[1]!.id).length, impact, substitutions: 0 };
  const cands = must(await admin.get(`/v1/substitutions/${first.id}/candidates`), 200, 'candidates') as any[];
  const pick = cands.find((c) => c.teacherId === teachers[2]!.id && c.available !== false) ?? cands.find((c) => c.available !== false) ?? cands[0];
  let accepted: unknown = null;
  if (pick) {
    must(await admin.post(`/v1/substitutions/${first.id}/propose`, { teacherId: pick.teacherId }), 200, 'propose');
    const who = teachers.findIndex((t) => t.id === pick.teacherId);
    let c = tLogin[who];
    if (!c) { await acceptInvitation(teachers[who]!.email); c = tLogin[who] = await login(teachers[who]!.email, PASSWORD); }
    accepted = (await c.post(`/v1/substitutions/${first.id}/respond`, { accept: true })).status;
  }
  const after = (must(await admin.get('/v1/substitutions'), 200, 'subs') as any[]).find((s) => s.id === first.id);
  return { leaveDay: day, affectedClasses: open.length, impact: impact.classes?.length ?? impact.count ?? impact, candidates: cands.length, substitute: pick?.name ?? pick?.teacherName, respond: accepted, status: after?.status };
});

await step('13. A class held today, approved, and paid at the teacher rate (compensation)', async () => {
  const today = todayLocal();
  const start = new Date(Date.now() + 2 * 60_000), end = new Date(Date.now() + 62 * 60_000);
  if (hmLocal(end) <= hmLocal(start)) return { skipped: 'too close to midnight for a same-day class' };
  const g = groups[3]!;
  const room = rooms.find((r) => r.campus === g.campus)!;
  const tIdx = 2;
  must(await admin.post('/v1/schedule/series', { groupId: g.id, teacherId: teachers[tIdx]!.id, roomId: room.id, weekday: isoDow(today), startTime: hmLocal(start), endTime: hmLocal(end), plannedBreakMinutes: 0, effectiveFrom: today, effectiveTo: today }), 201, 'series');
  const occ = (must(await admin.get(`/v1/occurrences?from=${today}&to=${today}&groupId=${g.id}`), 200, 'occ') as any[])[0];
  const t = tLogin[tIdx]!;
  must(await t.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'start', idempotencyKey: key() }), 200, 'start');
  const roster = must(await t.get(`/v1/occurrences/${occ.id}/roster`), 200, 'roster') as any;
  const list = (Array.isArray(roster) ? roster : roster.students ?? []) as any[];
  if (list.length) must(await t.post(`/v1/occurrences/${occ.id}/attendance`, { records: list.map((s: any, i: number) => ({ studentId: s.studentId ?? s.id, status: i % 5 ? 'present' : 'absent' })) }), 200, 'attendance');
  await sleep(125_000); // two full minutes of teaching
  must(await t.post(`/v1/occurrences/${occ.id}/session-actions`, { action: 'end', idempotencyKey: key(), manualExceptionReason: 'Pilot drill: short class by design' }), 200, 'end');
  const pending = (must(await admin.get('/v1/approvals/teaching'), 200, 'approvals') as any[]).find((a) => a.occurrenceId === occ.id);
  if (!pending) throw new Error('no teaching record for the class');
  must(await admin.post(`/v1/approvals/teaching/${pending.teachingSessionId}/approve`, { note: 'Pilot drill: short class approved by design' }), 200, 'approve');
  const after = (must(await admin.get('/v1/approvals/teaching'), 200, 'approvals') as any[]).find((a) => a.occurrenceId === occ.id);
  const comp = must(await admin.get(`/v1/teachers/${teachers[tIdx]!.id}/compensation`), 200, 'compensation');
  return { roster: list.length, before: { status: pending.approvalStatus, exceptions: pending.exceptions }, after, compensation: comp };
});

await step('14. Database totals (read-only)', async () => {
  const r = (await owner.query(`SELECT
      (SELECT count(*) FROM campuses WHERE org_id = $1)::int AS campuses, (SELECT count(*) FROM rooms WHERE org_id = $1)::int AS rooms,
      (SELECT count(*) FROM teachers WHERE org_id = $1)::int AS teachers, (SELECT count(*) FROM programs WHERE org_id = $1)::int AS programs,
      (SELECT count(*) FROM groups WHERE org_id = $1)::int AS groups, (SELECT count(*) FROM students WHERE org_id = $1)::int AS students,
      (SELECT count(*) FROM enrollments WHERE org_id = $1)::int AS enrollments, (SELECT count(*) FROM invoices WHERE org_id = $1)::int AS invoices,
      (SELECT count(*) FROM schedule_series WHERE org_id = $1)::int AS series, (SELECT count(*) FROM occurrences WHERE org_id = $1)::int AS occurrences`, [org!.orgId])).rows[0];
  return r;
});

report.finishedAt = new Date().toISOString();
report.summary = { ok: steps.filter((s) => s.ok).length, failed: steps.filter((s) => !s.ok).map((s) => s.step) };
writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(`report: ${OUT}`, report.summary);
await owner.end();
