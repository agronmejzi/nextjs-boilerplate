/** Requirement 11: read-only assistant with scoped queries, sources, period, method and permissions outside the model. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, key, publishWeekly, setup, teachClass, type Ctx } from './helpers';
import { setAssistantClient } from '../src/services/assistant/claude';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-08T10:00:00Z'); });
afterEach(async () => { setAssistantClient(null); await ctx.close(); });

/** Elira (one 300 € installment, due on the start date) and Dren enrolled; Friday classes for three weeks. */
async function school() {
  const admin = await ctx.as('admin@scantech.test');
  const enr = [];
  for (const s of [ctx.ids.studentElira, ctx.ids.studentDren]) enr.push((await admin.post(`/v1/students/${s}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY })).body);
  const { occurrences } = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-22',
  });
  return { admin, enr, occurrences };
}

const ask = (c: { post: (u: string, b: unknown) => Promise<{ status: number; body: any }> }, question: string) => c.post('/v1/assistant/questions', { question });

describe('read-only assistant', () => {
  it('answers collection and debt questions with period, method and source records, and exports CSV', async () => {
    const { enr } = await school();
    const finance = await ctx.as('finance@scantech.test');
    const pay = await finance.post('/v1/payments', { invoiceId: enr[0].invoiceId, amountCents: 10000, method: 'cash', receivedOn: FRIDAY, idempotencyKey: key() });
    expect(pay.status).toBe(201);

    const a = await ask(finance, 'Sa kemi arkëtuar këtë muaj?');
    expect(a.status).toBe(200);
    expect(a.body.provider).toBe('rules');
    const r = a.body.results[0];
    expect(r).toMatchObject({ tool: 'monthly_collections', range: { from: '2027-01-01', to: '2027-01-08' }, totals: { net: 10000 }, sourceCount: 1 });
    expect(r.rows).toEqual([expect.objectContaining({ month: '2027-01', net: 10000, payments: 1 })]);
    expect(r.method.sq).toContain('kthimet');
    expect(r.sources[0]).toMatchObject({ type: 'payment', link: '/app/finance' });
    expect(a.body.answer).toContain('100,00');

    // 90 days later: Dren's 300 € and Elira's remaining 200 € are older than 30 days.
    ctx.clock.set('2027-04-08T10:00:00Z');
    const d = await ask(finance, 'Which debts are older than 30 days?');
    expect(d.body.results[0]).toMatchObject({ tool: 'overdue_debts', range: { from: null, to: '2027-04-08' }, totals: { overdue: 50000, invoices: 2 } });
    expect(d.body.results[0].rows.map((x: any) => x.overdue).sort()).toEqual([20000, 30000]);
    const d90 = await ask(finance, 'Borxhet më të vjetra se 120 ditë');
    expect(d90.body.results[0].totals).toMatchObject({ invoices: 0 });

    const csv = await ctx.app.inject({ method: 'GET', url: `/v1/assistant/questions/${d.body.id}/results/0/csv`, headers: { authorization: `Bearer ${finance.token}` } });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('Berisha');
    expect(csv.body).toContain('300.00');
    // Only the person who asked can export their answer.
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get(`/v1/assistant/questions/${d.body.id}/results/0/csv`)).status).toBe(404);
    expect((await finance.get('/v1/assistant')).body.history).toHaveLength(3);
    const audit = (await admin.get('/v1/audit')).body;
    expect(audit.some((e: any) => e.action === 'assistant.query')).toBe(true);
  });

  it('checks permissions on every query, outside any model', async () => {
    await school();
    const manager = await ctx.as('manager@scantech.test');
    const m = await ask(manager, 'How much did we collect this month?');
    expect(m.body.results[0]).toMatchObject({ tool: 'monthly_collections', unavailable: 'no_permission', rows: [] });
    expect(m.body.answer).toContain('Nuk keni leje');
    // Teachers may ask their own HR questions, but finance figures stay closed to them.
    expect((await ask(await ctx.as('teacher@scantech.test'), 'Sa kemi arkëtuar?')).body.results[0].unavailable).toBe('no_permission');
    expect((await ask(await ctx.as('guardian@scantech.test'), 'Sa kemi arkëtuar?')).status).toBe(403);
    // Another school sees only its own records.
    const other = await ask(await ctx.as('admin@demo-two.test'), 'Si ka ecur regjistrimi këtë muaj?');
    expect(other.body.results[0].totals.new).toBe(0);
    const mine = await ask(await ctx.as('admin@scantech.test'), 'Si ka ecur regjistrimi këtë muaj?');
    expect(mine.body.results[0]).toMatchObject({ tool: 'enrollment_trend', totals: { new: 2 } });
    // Read-only: requests to act get an explanation, no query.
    const act = await ask(manager, 'Anulo orën e së premtes');
    expect(act.body).toMatchObject({ needsDetails: true, results: [] });
  });

  it('finds free rooms, asks for missing times, and lists repeated confirmed absences', async () => {
    const { occurrences } = await school();
    const admin = await ctx.as('admin@scantech.test');
    const rooms = await ask(admin, 'Cilat salla janë të lira 2027-01-08 17:30-19:00?');
    const res = rooms.body.results[0];
    expect(res.tool).toBe('room_availability');
    expect(res.rows.find((x: any) => x.room === 'Salla 1 (Laborator)').status).toContain('Python Fillestar A 17:00–20:00');
    expect(res.rows.find((x: any) => x.room === 'Salla 2').status).toBe('free');
    expect(res.totals.free).toBe(res.totals.rooms - 1);
    expect((await ask(admin, 'Cilat salla janë të lira nesër?')).body).toMatchObject({ needsDetails: true, results: [] });

    const teacher = await ctx.as('teacher@scantech.test');
    for (const o of occurrences) {
      await teachClass(ctx, teacher, o, { attendance: [{ studentId: ctx.ids.studentElira, status: 'present' }, { studentId: ctx.ids.studentDren, status: 'absent' }] });
    }
    ctx.clock.set('2027-01-23T10:00:00Z');
    const abs = await ask(await ctx.as('manager@scantech.test'), 'Kush ka mungesa të përsëritura në 30 ditët e fundit?');
    expect(abs.body.results[0]).toMatchObject({ tool: 'repeated_absences', range: { from: '2026-12-25', to: '2027-01-23' }, totals: { students: 1 } });
    expect(abs.body.results[0].rows[0]).toMatchObject({ student: 'Dren Berisha', absences: 3, confirmed: 3 });
    expect(abs.body.results[0].method.sq).toContain('mbështetëse');
  });

  it('lets the model choose queries but runs them with the person\'s permissions and without student names', async () => {
    const { occurrences } = await school();
    const teacher = await ctx.as('teacher@scantech.test');
    await teachClass(ctx, teacher, occurrences[0], { attendance: [{ studentId: ctx.ids.studentDren, status: 'absent' }] });
    const sent: any[] = [];
    let call = 0;
    setAssistantClient({ beta: { messages: { create: (async (req: any) => {
      sent.push(JSON.parse(JSON.stringify(req)));
      call++;
      if (call === 1) {
        return { stop_reason: 'tool_use', content: [
          { type: 'tool_use', id: 't1', name: 'repeated_absences', input: { minAbsences: 1 } },
          { type: 'tool_use', id: 't2', name: 'monthly_collections', input: {} },
          { type: 'tool_use', id: 't3', name: 'delete_student', input: {} },
        ] };
      }
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Një student ka një mungesë të konfirmuar në 30 ditët e fundit.' }] };
    }) as any } } });
    const manager = await ctx.as('manager@scantech.test');
    const a = await ask(manager, 'Kush mungon dhe sa kemi arkëtuar?');
    expect(a.body.provider).toBe('claude');
    expect(a.body.answer).toContain('mungesë');
    expect(a.body.results.map((r: any) => [r.tool, r.unavailable ?? null])).toEqual([['repeated_absences', null], ['monthly_collections', 'no_permission']]);
    // The person sees names; the model saw student numbers only, and unknown tools were refused.
    expect(a.body.results[0].rows[0].student).toBe('Dren Berisha');
    const toolResults = sent[1].messages[2].content;
    expect(JSON.stringify(toolResults)).not.toContain('Dren');
    expect(JSON.stringify(toolResults)).toContain('SCA-00002');
    expect(toolResults.find((t: any) => t.tool_use_id === 't3')).toMatchObject({ is_error: true });
    expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default' });
    expect(sent[0].tools.map((t: any) => t.name)).not.toContain('delete_student');

    // If the model cannot be reached, the offline planner answers and says so.
    setAssistantClient({ beta: { messages: { create: (async () => { throw new Error('network down'); }) as any } } });
    const b = await ask(await ctx.as('admin@scantech.test'), 'Si ka ecur regjistrimi këtë muaj?');
    expect(b.body.provider).toBe('rules');
    expect(b.body.results[0].totals.new).toBe(2);
    expect(b.body.answer).toContain('pa modelin');
  });
});
