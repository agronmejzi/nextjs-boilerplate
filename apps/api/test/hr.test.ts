/** HR, leave and substitution (requirements 25-28): acceptance scenarios C and D. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publishWeekly, setup, type Client, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

async function types(c: Client) {
  const list = (await c.get('/v1/leave-types')).body as any[];
  return Object.fromEntries(list.map((t) => [t.code, t.id])) as Record<string, string>;
}
async function balance(c: Client, userId: string, code: string) {
  const list = (await c.get(`/v1/staff/${userId}/leave-balances?year=2027`)).body as any[];
  return list.find((b) => b.code === code);
}
const days = (minutes: number) => Math.round((minutes / 360) * 100) / 100; // six-hour days

describe('scenario C: leave balances', () => {
  it('20 + 4 carried - 10 used = 14; pending projects 9; approval leaves 9; cancellation restores 14; medical separate; 2 h = 2 h', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const arben = ids.users.teacher!;
    const T = await types(teacher);

    expect((await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year: 2027, kind: 'entitlement', days: 20, note: 'Annual entitlement 2027' })).status).toBe(201);
    await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year: 2027, kind: 'carryover', days: 4, note: 'Carried from 2026' });
    await admin.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.medical, year: 2027, kind: 'entitlement', days: 20, note: 'Medical entitlement 2027' });
    // Nobody adjusts their own balance; a teacher cannot adjust at all.
    expect((await teacher.post('/v1/leave-ledger', { userId: arben, leaveTypeId: T.annual, year: 2027, kind: 'adjustment', days: 5, note: 'more please' })).status).toBe(403);

    // Ten days used in February (two working weeks).
    for (const [from, to] of [['2027-02-01', '2027-02-05'], ['2027-02-08', '2027-02-12']]) {
      const r = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: from, endDate: to, reason: 'Family trip' });
      expect(r.body).toMatchObject({ minutes: 1800, days: 5 });
      expect((await manager.post(`/v1/leave-requests/${r.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    }
    let b = await balance(teacher, arben, 'annual');
    expect(days(b.entitlementMinutes)).toBe(20);
    expect(days(b.carryoverMinutes)).toBe(4);
    expect(days(b.usedMinutes)).toBe(10);
    expect(days(b.availableMinutes)).toBe(14);

    // A pending five-day request projects 9 without posting anything.
    const march = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2027-03-01', endDate: '2027-03-05', reason: 'Moving house' });
    expect(march.status).toBe(201);
    b = await balance(teacher, arben, 'annual');
    expect([days(b.availableMinutes), days(b.pendingMinutes), days(b.projectedMinutes)]).toEqual([14, 5, 9]);
    const tooMuch = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2027-04-05', endDate: '2027-04-16' });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe('insufficient_balance');

    // Only the manager decides; not the teacher, not a colleague.
    expect((await teacher.post(`/v1/leave-requests/${march.body.id}/decision`, { action: 'approve' })).status).toBe(403);
    expect((await teacher2.post(`/v1/leave-requests/${march.body.id}/decision`, { action: 'approve' })).status).toBe(403);
    expect((await teacher2.get(`/v1/leave-requests/${march.body.id}`)).status).toBe(404);
    const seen = (await manager.get('/v1/leave-requests?scope=to_decide')).body;
    expect(seen.map((r: any) => r.id)).toContain(march.body.id);
    expect(seen.find((r: any) => r.id === march.body.id).reason).toBe('Moving house');

    expect((await manager.post(`/v1/leave-requests/${march.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    expect((await manager.post(`/v1/leave-requests/${march.body.id}/decision`, { action: 'approve' })).body.error.code).toBe('not_pending');
    b = await balance(teacher, arben, 'annual');
    // February (10 days) and March (5) are both still ahead of the test clock (8 January).
    expect([days(b.availableMinutes), days(b.pendingMinutes), days(b.approvedFutureMinutes)]).toEqual([9, 0, 15]);

    // Cancellation restores 14, once.
    expect((await teacher.post(`/v1/leave-requests/${march.body.id}/cancel`, { note: 'Plans changed' })).body.status).toBe('cancelled');
    expect((await teacher.post(`/v1/leave-requests/${march.body.id}/cancel`, { note: 'Plans changed' })).body.status).toBe('cancelled');
    b = await balance(teacher, arben, 'annual');
    expect(days(b.availableMinutes)).toBe(14);
    const ledger = (await teacher.get(`/v1/staff/${arben}/leave-ledger?year=2027`)).body;
    expect(ledger.filter((l: any) => l.requestNumber === seen.find((r: any) => r.id === march.body.id).number).map((l: any) => l.kind)).toEqual(['used', 'reversal']);

    // Three medical days stay separate, need a document, and stay private.
    expect((await teacher.post('/v1/leave-requests', { leaveTypeId: T.medical, startDate: '2027-03-08', endDate: '2027-03-10' })).body.error.code).toBe('document_required');
    const med = await teacher.post('/v1/leave-requests', {
      leaveTypeId: T.medical, startDate: '2027-03-08', endDate: '2027-03-10', reason: 'Surgery recovery',
      document: { filename: 'raport.pdf', contentType: 'application/pdf', dataBase64: PDF },
    });
    expect(med.status).toBe(201);
    const asManager = (await manager.get(`/v1/leave-requests/${med.body.id}`)).body;
    expect(asManager).toMatchObject({ leaveType: 'Mungesë', leaveTypeCode: null, reason: null, documents: [] });
    expect((await manager.post(`/v1/leave-requests/${med.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
    const asAdmin = (await admin.get(`/v1/leave-requests/${med.body.id}`)).body;
    expect(asAdmin.reason).toBe('Surgery recovery');
    expect((await manager.get(`/v1/leave-documents/${asAdmin.documents[0].id}`)).status).toBe(404);
    const file = await ctx.app.inject({ method: 'GET', url: `/v1/leave-documents/${asAdmin.documents[0].id}`, headers: { authorization: `Bearer ${admin.token}` } });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(days((await balance(teacher, arben, 'medical')).usedMinutes)).toBe(3);
    expect(days((await balance(teacher, arben, 'annual')).availableMinutes)).toBe(14);
    expect(await balance(manager, arben, 'medical')).toBeUndefined();

    // A two-hour request on a six-hour day consumes exactly two hours.
    const hourly = await teacher.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2027-03-15', endDate: '2027-03-15', startTime: '10:00', endTime: '12:00' });
    expect(hourly.body).toMatchObject({ minutes: 120, days: 0.33 });
    await manager.post(`/v1/leave-requests/${hourly.body.id}/decision`, { action: 'approve' });
    b = await balance(teacher, arben, 'annual');
    expect(b.availableMinutes).toBe(14 * 360 - 120);

    // Approver messages carry no leave type or reason.
    await ctx.drain();
    const inbox = (await manager.get('/v1/notifications')).body as any[];
    const leaveMsgs = inbox.filter((n) => n.eventType === 'leave_requested');
    expect(leaveMsgs.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(leaveMsgs)).not.toMatch(/Surgery|Moving|mjekësor|Medical/i);
  });

  it('two approval levels, information requests, suggested dates, decline with reason and withdrawal', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const T = await types(teacher);

    const unpaid = await teacher.post('/v1/leave-requests', { leaveTypeId: T.unpaid, startDate: '2027-05-03', endDate: '2027-05-07' });
    let r = (await manager.post(`/v1/leave-requests/${unpaid.body.id}/decision`, { action: 'approve' })).body;
    expect(r).toMatchObject({ status: 'pending', level: 2 });
    expect((await manager.post(`/v1/leave-requests/${unpaid.body.id}/decision`, { action: 'approve' })).status).toBe(403);
    r = (await admin.post(`/v1/leave-requests/${unpaid.body.id}/decision`, { action: 'approve' })).body;
    expect(r.status).toBe('approved');

    const fam = await teacher.post('/v1/leave-requests', { leaveTypeId: T.family, startDate: '2027-06-07', endDate: '2027-06-08' });
    expect((await manager.post(`/v1/leave-requests/${fam.body.id}/decision`, { action: 'decline' })).status).toBe(400);
    await manager.post(`/v1/leave-requests/${fam.body.id}/decision`, { action: 'suggest_dates', suggestedStart: '2027-06-14', suggestedEnd: '2027-06-15', note: 'Exams that week' });
    r = (await teacher.post(`/v1/leave-requests/${fam.body.id}/respond`, { acceptSuggestion: true })).body;
    expect(r).toMatchObject({ status: 'pending', startDate: '2027-06-14', endDate: '2027-06-15' });
    await manager.post(`/v1/leave-requests/${fam.body.id}/decision`, { action: 'request_info', note: 'Who covers your lab?' });
    r = (await teacher.post(`/v1/leave-requests/${fam.body.id}/respond`, { note: 'Vesa agreed' })).body;
    expect(r.status).toBe('pending');
    r = (await manager.post(`/v1/leave-requests/${fam.body.id}/decision`, { action: 'decline', note: 'Lab inspection that day' })).body;
    expect(r).toMatchObject({ status: 'declined', decisionNote: 'Lab inspection that day' });
    expect(r.events.map((e: any) => e.action)).toEqual(['submitted', 'dates_suggested', 'suggestion_accepted', 'info_requested', 'info_given', 'declined']);

    const w = await teacher.post('/v1/leave-requests', { leaveTypeId: T.training, startDate: '2027-07-05', endDate: '2027-07-05' });
    expect((await teacher.post(`/v1/leave-requests/${w.body.id}/withdraw`)).body.status).toBe('withdrawn');
    // Overlap with an approved request is refused; the manager escalates another to HR.
    expect((await teacher.post('/v1/leave-requests', { leaveTypeId: T.training, startDate: '2027-05-05', endDate: '2027-05-05' })).body.error.code).toBe('overlapping_request');
    const esc = await teacher.post('/v1/leave-requests', { leaveTypeId: T.training, startDate: '2027-07-12', endDate: '2027-07-12' });
    await manager.post(`/v1/leave-requests/${esc.body.id}/decision`, { action: 'escalate', note: 'Budget question' });
    expect((await manager.post(`/v1/leave-requests/${esc.body.id}/decision`, { action: 'approve' })).status).toBe(403);
    expect((await admin.post(`/v1/leave-requests/${esc.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');

    // Delegation: the manager delegates to finance for a period.
    await manager.post('/v1/leave-delegations', { toUserId: ids.users.finance, startsOn: '2027-01-01', endsOn: '2027-01-31' });
    const finance = await ctx.as('finance@scantech.test');
    const d = await teacher.post('/v1/leave-requests', { leaveTypeId: T.training, startDate: '2027-07-19', endDate: '2027-07-19' });
    expect((await finance.post(`/v1/leave-requests/${d.body.id}/decision`, { action: 'approve' })).body.status).toBe('approved');
  });

  it('HR records keep disciplinary notes restricted', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const cred = await admin.post(`/v1/staff/${ids.users.teacher}/records`, { kind: 'credential', title: 'Python certification', validUntil: '2028-06-30' });
    const disc = await admin.post(`/v1/staff/${ids.users.teacher}/records`, { kind: 'disciplinary', title: 'Late to exam supervision', details: 'Written note' });
    // Files on records (25): content-checked, readable by the person and HR readers; restricted files stay hidden.
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF').toString('base64');
    expect((await admin.post(`/v1/staff-records/${cred.body.id}/files`, { filename: 'cert.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('hello').toString('base64') })).status).toBe(400);
    const credFile = await admin.post(`/v1/staff-records/${cred.body.id}/files`, { filename: 'cert.pdf', contentType: 'application/pdf', dataBase64: pdf });
    expect(credFile.status).toBe(201);
    const discFile = await admin.post(`/v1/staff-records/${disc.body.id}/files`, { filename: 'note.pdf', contentType: 'application/pdf', dataBase64: pdf });
    expect((await manager.post(`/v1/staff-records/${cred.body.id}/files`, { filename: 'x.pdf', contentType: 'application/pdf', dataBase64: pdf })).status).toBe(403);
    const download = (token: string, id: string) => ctx.app.inject({ method: 'GET', url: `/v1/staff-record-files/${id}`, headers: { authorization: `Bearer ${token}` } });
    const got = await download(teacher.token, credFile.body.id);
    expect(got.statusCode).toBe(200);
    expect(got.body.startsWith('%PDF-')).toBe(true);
    expect((await download(manager.token, credFile.body.id)).statusCode).toBe(200);
    expect((await download(manager.token, discFile.body.id)).statusCode).toBe(404);
    expect((await download(teacher.token, discFile.body.id)).statusCode).toBe(404);
    expect((await manager.post(`/v1/staff/${ids.users.teacher}/records`, { kind: 'evaluation', title: 'x' })).status).toBe(403);
    const asManager = (await manager.get(`/v1/staff/${ids.users.teacher}`)).body;
    expect(asManager.records.map((r: any) => r.kind)).toEqual(['credential']);
    expect(asManager.records[0].files).toEqual([expect.objectContaining({ id: credFile.body.id, fileName: 'cert.pdf', contentType: 'application/pdf' })]);
    expect(asManager).toMatchObject({ managerName: 'Driton Morina', dayMinutes: 360 });
    expect((await admin.get(`/v1/staff/${ids.users.teacher}`)).body.records).toHaveLength(2);
    expect((await teacher.get(`/v1/staff/${ids.users.teacher2}`)).status).toBe(403);
    expect((await teacher.get(`/v1/staff/${ids.users.teacher}`)).body.records.map((r: any) => r.kind)).toEqual(['credential']);
    const staff = (await manager.get('/v1/staff')).body;
    expect(staff.map((s: any) => s.fullName)).toEqual(expect.arrayContaining(['Arben Krasniqi', 'Vesa Bytyqi', 'Arta Shala']));
    expect((await teacher.get('/v1/staff')).status).toBe(403);
  });
});

describe('scenario D: substitution', () => {
  it('12 sessions in three groups: all shown, substitute only after confirmation, uncovered flagged, one update per change, no reason', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');
    const guardian = await ctx.as('guardian@scantech.test');
    const T = await types(teacher2);

    const pgc = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await pgc.connect();
    const groupC = (await pgc.query(
      `INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) SELECT org_id, program_id, campus_id, 'Python Fillestar C', 16, 30000 FROM groups WHERE id = $1 RETURNING id`,
      [ids.groupPython],
    )).rows[0].id as string;
    await pgc.end();
    const catalog = (await admin.get('/v1/catalog')).body;
    const groupWeb = catalog.groups.find((g: any) => g.name === 'Web Frontend B').id;

    const vesa = { teacherId: ids.teacherVesa, from: '2027-03-01', to: '2027-03-12' };
    const publish = (groupId: string, roomId: string, weekday: number, start: string, end: string, teacherId = vesa.teacherId) =>
      publishWeekly(admin, { groupId, roomId, weekday, start, end, teacherId, from: vesa.from, to: vesa.to });
    await publish(ids.groupPython, ids.roomA1, 1, '10:00', '11:30');
    await publish(ids.groupPython, ids.roomA1, 3, '10:00', '11:30');
    await publish(groupWeb, ids.roomA2, 2, '10:00', '11:30');
    await publish(groupWeb, ids.roomA2, 4, '10:00', '11:30');
    await publish(groupC, ids.roomA1, 5, '14:00', '15:30');
    await publish(groupC, ids.roomA2, 1, '14:00', '15:30');
    // Arben already teaches on Thursday mornings: he cannot cover the Thursday Web classes.
    await publish(ids.groupPython, ids.roomA1, 4, '10:00', '11:30', ids.teacherArben);
    await admin.post(`/v1/students/${ids.studentElira}/enrollments`, { groupId: ids.groupPython, startDate: '2027-01-08' });
    await admin.post(`/v1/students/${ids.studentDren}/enrollments`, { groupId: groupWeb, startDate: '2027-01-08' });

    await admin.post('/v1/leave-ledger', { userId: ids.users.teacher2, leaveTypeId: T.annual, year: 2027, kind: 'entitlement', days: 20, note: 'Annual entitlement 2027' });
    const req = await teacher2.post('/v1/leave-requests', { leaveTypeId: T.annual, startDate: '2027-03-01', endDate: '2027-03-12', reason: 'Wedding abroad' });
    expect(req.body.days).toBe(10);

    // The manager sees every affected class before deciding.
    const impact = (await manager.get(`/v1/leave-requests/${req.body.id}/impact`)).body;
    expect(impact.classes).toHaveLength(12);
    expect(impact.groups).toBe(3);
    await manager.post(`/v1/leave-requests/${req.body.id}/decision`, { action: 'approve' });

    let subs = (await manager.get('/v1/substitutions')).body as any[];
    expect(subs).toHaveLength(12);
    const uncovered = subs.filter((s) => s.status === 'uncovered');
    expect(uncovered.map((s) => s.groupName)).toEqual(['Web Frontend B', 'Web Frontend B']); // the two Thursdays
    expect(JSON.stringify(subs)).not.toContain('Wedding');

    // Rank and propose: the occurrence keeps its teacher until the substitute confirms.
    const monday = subs.find((s) => s.groupName === 'Python Fillestar A' && s.localDate === '2027-03-01');
    const cands = (await manager.get(`/v1/substitutions/${monday.id}/candidates`)).body;
    expect(cands[0]).toMatchObject({ teacherId: ids.teacherArben, qualified: true, busy: false, costCents: 2250 });
    expect((await manager.post(`/v1/substitutions/${uncovered[0].id}/propose`, { teacherId: ids.teacherArben })).body.error.code).toBe('not_available');
    await manager.post(`/v1/substitutions/${monday.id}/propose`, { teacherId: ids.teacherArben });
    let occ = (await admin.get(`/v1/occurrences/${monday.occurrenceId}`)).body;
    expect(occ.teacherId ?? occ.teacher?.id).toBe(ids.teacherVesa);

    const offers = (await teacher.get('/v1/me/substitution-offers')).body;
    expect(offers).toHaveLength(1);
    expect(JSON.stringify(offers)).not.toMatch(/Wedding|LV-/);
    expect((await teacher2.post(`/v1/substitutions/${monday.id}/respond`, { accept: true })).status).toBe(404);
    expect((await teacher.post(`/v1/substitutions/${monday.id}/respond`, { accept: true })).body.replayed).toBe(false);
    expect((await teacher.post(`/v1/substitutions/${monday.id}/respond`, { accept: true })).body.replayed).toBe(true);
    occ = (await admin.get(`/v1/occurrences/${monday.occurrenceId}`)).body;
    expect(occ.teacherId ?? occ.teacher?.id).toBe(ids.teacherArben);

    // One update to the guardian for this change, naming the substitute and not the reason.
    await ctx.drain();
    await ctx.drain();
    const inbox = ((await guardian.get('/v1/notifications')).body as any[]).filter((n) => n.eventType === 'substitute_assigned' && n.channel === 'in_app');
    expect(inbox).toHaveLength(1);
    expect(inbox[0].body).toContain('Arben Krasniqi');
    expect(JSON.stringify(inbox)).not.toMatch(/Wedding|leje|leave/i);

    subs = (await manager.get('/v1/substitutions?status=confirmed')).body;
    expect(subs).toHaveLength(1);
    // A teacher cannot use the manager endpoints.
    expect((await teacher.get('/v1/substitutions')).status).toBe(403);

    // Information centers (15): Vesa sees her leave and the classes handed over; Arben sees the one he covers.
    const vesaInfo = (await teacher2.get('/v1/teacher/info-center?from=2027-03-01&to=2027-03-07')).body;
    expect(vesaInfo.leave).toEqual([expect.objectContaining({ startDate: '2027-03-01', endDate: '2027-03-12', status: 'approved' })]);
    expect(vesaInfo.substitutions.every((x: any) => x.role === 'given')).toBe(true);
    expect(vesaInfo.substitutions.find((x: any) => x.occurrenceId === monday.occurrenceId)).toMatchObject({ status: 'confirmed', substituteTeacher: 'Arben Krasniqi' });
    const arbenInfo = (await teacher.get('/v1/teacher/info-center?from=2027-03-01&to=2027-03-07')).body;
    expect(arbenInfo.substitutions).toEqual([expect.objectContaining({ role: 'covering', occurrenceId: monday.occurrenceId, originalTeacher: expect.any(String) })]);
    expect(arbenInfo.leave).toEqual([]);
    expect(JSON.stringify(arbenInfo)).not.toContain('Wedding');
  });
});
