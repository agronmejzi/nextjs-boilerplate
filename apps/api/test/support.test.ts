/** Requirement 38: supportive follow-up flags with evidence, correction, meetings and outcomes. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('student support', () => {
  it('flags repeated absences and missing work with evidence, allows correction, records meetings and outcomes', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    for (const s of [ids.studentElira, ids.studentDren]) await admin.post(`/v1/students/${s}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    const { occurrences } = await publishWeekly(admin, {
      groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 5, start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-22',
    });
    const teacher = await ctx.as('teacher@scantech.test');
    // Two homeworks nobody hands in.
    const hws: string[] = [];
    for (const [i, due] of ['2027-01-10T22:00:00Z', '2027-01-17T22:00:00Z'].entries()) {
      hws.push((await teacher.post(`/v1/groups/${ids.groupPython}/assessments`, { kind: 'homework', title: `Detyra ${i + 1}`, dueAt: due, publish: true })).body.id);
    }
    const student = await ctx.as('student@scantech.test');
    for (const o of occurrences) {
      await teachClass(ctx, teacher, o, { attendance: [{ studentId: ids.studentElira, status: 'present' }, { studentId: ids.studentDren, status: 'absent' }] });
    }
    ctx.clock.set('2027-01-23T09:00:00Z');

    const manager = await ctx.as('manager@scantech.test');
    expect((await teacher.get('/v1/support/flags')).status).toBe(403);
    const scan = await manager.post('/v1/support/scan', {});
    expect(scan.body).toMatchObject({ students: 2, flagged: 2 });
    const flags = (await manager.get('/v1/support/flags')).body;
    const dren = flags.find((f: any) => f.studentId === ids.studentDren && f.signal === 'repeated_absences');
    const elira = flags.find((f: any) => f.studentId === ids.studentElira);
    expect(flags.map((f: any) => f.signal).sort()).toEqual(['missing_assignments', 'missing_assignments', 'repeated_absences']);
    expect(dren).toMatchObject({ signal: 'repeated_absences', status: 'open', summary: { absences: 3, recorded: 3 } });
    expect(elira).toMatchObject({ signal: 'missing_assignments', summary: { missing: 2 } });
    // Scanning again keeps one active flag per student and signal; nobody else can see them.
    await manager.post('/v1/support/scan', {});
    expect((await manager.get('/v1/support/flags')).body).toHaveLength(3);
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get(`/v1/support/flags/${dren.id}`)).status).toBe(404);
    expect((await ctx.as('guardian@scantech.test')).get('/v1/support/flags').then((r) => r.status)).resolves.toBe(403);
    void student;

    // Evidence: the three absences, each correctable. One was an excused absence recorded wrongly.
    const detail = (await manager.get(`/v1/support/flags/${dren.id}`)).body;
    expect(detail.evidence.map((e: any) => e.value)).toEqual(['absent', 'absent', 'absent']);
    expect((await manager.post(`/v1/support/flags/${dren.id}/corrections`, { type: 'attendance', recordId: ids.studentDren, reason: 'Gabim' })).body.error.code).toBe('not_in_evidence');
    const corrected = (await manager.post(`/v1/support/flags/${dren.id}/corrections`, { type: 'attendance', recordId: detail.evidence[0].id, reason: 'Mungesë e arsyetuar me raport mjekësor' })).body;
    // With one absence fewer the rule no longer holds; nobody had acted yet, so the flag clears itself.
    expect(corrected).toMatchObject({ status: 'cleared', signalHolds: false, closedReason: 'signal_cleared' });
    expect(corrected.corrections).toHaveLength(1);

    // Meeting with Elira's guardian, follow-up, then a resolved outcome.
    const met = (await manager.post(`/v1/support/flags/${elira.id}/notes`, {
      kind: 'meeting', at: '2027-01-23T09:30:00Z', participants: 'Kujdestari, mësuesi', summary: 'Elira punon me orar pune të pasdites; ramë dakord për afat shtesë.',
      nextStep: 'Dorëzon detyrat brenda javës', followUpOn: '2027-01-30',
    })).body;
    expect(met).toMatchObject({ status: 'in_follow_up', nextFollowUp: '2027-01-30', assignedName: expect.any(String) });
    expect((await manager.patch(`/v1/support/flags/${elira.id}`, { status: 'dismissed' })).body.error.code).toBe('reason_required');
    const done = (await manager.post(`/v1/support/flags/${elira.id}/notes`, { kind: 'follow_up', at: '2027-01-30T10:00:00Z', summary: 'Të dyja detyrat u dorëzuan.', outcome: 'resolved' })).body;
    expect(done).toMatchObject({ status: 'resolved', closedReason: 'outcome_resolved' });
    expect(done.notes.map((n: any) => n.kind)).toEqual(['meeting', 'follow_up']);
    expect((await manager.get('/v1/support/flags')).body.map((f: any) => f.signal)).toEqual(['missing_assignments']);
    expect((await manager.get('/v1/support/flags?status=closed')).body).toHaveLength(2);
    expect((await manager.get('/v1/support/flags')).body).toHaveLength(1);
    expect((await manager.patch(`/v1/support/flags/${flags.find((f: any) => f.studentId === ids.studentDren && f.signal === 'missing_assignments').id}`, { status: 'dismissed', reason: 'Detyrat u dorëzuan në letër' })).body.status).toBe('dismissed');
    // The same evidence does not reopen a flag staff have closed.
    await manager.post('/v1/support/scan', {});
    expect((await manager.get('/v1/support/flags')).body).toEqual([]);

    // After the retention period closed flags lose their evidence and leave the list.
    ctx.clock.set('2027-08-30T09:00:00Z');
    await manager.post('/v1/support/scan', {});
    expect((await manager.get('/v1/support/flags?status=closed')).body).toEqual([]);
    expect((await manager.get(`/v1/support/flags/${dren.id}`)).body.evidence).toEqual([]);
  });
});
