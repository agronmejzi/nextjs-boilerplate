/** Requirement 43: staff tasks with visibility, board moves, checklist progress, comments, files, recurrence, reminders, weekly report. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex').toString('base64');

describe('staff tasks', () => {
  it('assigns, tracks, comments, attaches, repeats, reminds and reports', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const teacher2 = await ctx.as('teacher2@scantech.test');

    const obj = (await manager.post('/v1/objectives', { title: 'Përgatitja e semestrit pranveror', dueOn: '2027-02-15' })).body.id;
    expect((await teacher.post('/v1/objectives', { title: 'X' })).status).toBe(403);

    // Manager assigns a task with a checklist; the teacher sees it and gets notified.
    const t1 = await manager.post('/v1/tasks', {
      title: 'Përditëso planin e kursit Python', assigneeUserId: ids.users.teacher, priority: 'high', dueOn: '2027-01-11', objectiveId: obj,
      checklist: [{ text: 'Java 1-4' }, { text: 'Java 5-8' }, { text: 'Projekti final' }, { text: 'Rishikimi' }],
    });
    expect(t1.status).toBe(201);
    expect(t1.body.number).toBe('T-000001');
    expect((await (await ctx.as('admin@demo-two.test')).get(`/v1/tasks/${t1.body.id}`)).status).toBe(404);
    // A teacher cannot assign to others; their own task is theirs.
    const own = await teacher.post('/v1/tasks', { title: 'Porosit markera', assigneeUserId: ids.users.teacher2 });
    expect(own.status).toBe(201);
    expect((await teacher.get(`/v1/tasks/${own.body.id}`)).body.assigneeUserId).toBe(ids.users.teacher);
    expect((await teacher2.get(`/v1/tasks/${t1.body.id}`)).status).toBe(404);
    expect((await teacher2.get('/v1/tasks')).body).toHaveLength(0);
    expect((await teacher.get('/v1/tasks')).body).toHaveLength(2);
    expect((await teacher.get('/v1/tasks?scope=all')).body).toHaveLength(2);
    expect((await manager.get('/v1/tasks?scope=all')).body).toHaveLength(2);
    expect((await teacher.patch(`/v1/tasks/${t1.body.id}`, { assigneeUserId: ids.users.teacher2 })).status).toBe(403);

    // Board move and checklist progress; comment notifies the creator; a PNG attaches, a fake does not.
    const half = [{ text: 'Java 1-4', done: true }, { text: 'Java 5-8', done: true }, { text: 'Projekti final', done: false }, { text: 'Rishikimi', done: false }];
    expect((await teacher.patch(`/v1/tasks/${t1.body.id}`, { status: 'in_progress', checklist: half, position: 1 })).status).toBe(200);
    await teacher.post(`/v1/tasks/${t1.body.id}/comments`, { body: 'Projekti final pret miratimin e menaxherit.' });
    expect((await teacher.post(`/v1/tasks/${t1.body.id}/files`, { filename: 'plani.png', contentType: 'image/png', dataBase64: PNG })).status).toBe(201);
    expect((await teacher.post(`/v1/tasks/${t1.body.id}/files`, { filename: 'x.pdf', contentType: 'application/pdf', dataBase64: PNG })).body.error.code).toBe('file_type_mismatch');
    const d = (await manager.get(`/v1/tasks/${t1.body.id}`)).body;
    expect(d).toMatchObject({ status: 'in_progress', progress: 50, objectiveTitle: 'Përgatitja e semestrit pranveror' });
    expect(d.comments.filter((c: any) => c.kind === 'comment')).toHaveLength(1);
    expect(d.comments.map((c: any) => c.body)).toContain('status:todo>in_progress');
    expect(d.files).toHaveLength(1);
    const fileUrl = `/v1/task-files/${d.files[0].id}`;
    expect((await ctx.app.inject({ method: 'GET', url: fileUrl, headers: { authorization: `Bearer ${manager.token}` } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: fileUrl, headers: { authorization: `Bearer ${teacher2.token}` } })).statusCode).toBe(404);
    expect((await manager.get('/v1/tasks?scope=all')).body.find((t: any) => t.id === t1.body.id)).toMatchObject({ comments: 1, files: 1, progress: 50 });

    // Recurring weekly task: completing it late creates the next one from the previous due date.
    const rec = (await manager.post('/v1/tasks', { title: 'Kontrollo regjistrin e prezencës', assigneeUserId: ids.users.teacher2, dueOn: '2027-01-08', recurrence: { freq: 'weekly', interval: 1 } })).body;
    ctx.clock.set('2027-01-12T09:00:00Z');
    const done = (await teacher2.patch(`/v1/tasks/${rec.id}`, { status: 'done' })).body;
    expect(done.next.number).toBe('T-000004');
    const next = (await teacher2.get(`/v1/tasks/${done.next.id}`)).body;
    expect(next).toMatchObject({ dueOn: '2027-01-15', status: 'todo', recurrence: { freq: 'weekly', interval: 1 } });
    expect((await teacher2.patch(`/v1/tasks/${rec.id}`, { status: 'todo' })).body.error.code).toBe('series_open');

  });

  it('reminds about overdue tasks every 3 days and writes the weekly report', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    const teacher = await ctx.as('teacher@scantech.test');
    const obj = (await manager.post('/v1/objectives', { title: 'Semestri pranveror' })).body.id;
    const t1 = await manager.post('/v1/tasks', { title: 'Plani i kursit', assigneeUserId: ids.users.teacher, dueOn: '2027-01-11', objectiveId: obj });
    await manager.post('/v1/tasks', { title: 'Raporti i prezencës', assigneeUserId: ids.users.teacher2, dueOn: '2027-01-20' });
    const late = (await manager.post('/v1/tasks', { title: 'Inventari i klasës', assigneeUserId: ids.users.teacher2, dueOn: '2027-01-08' })).body.id;
    await teacher.post(`/v1/tasks/${t1.body.id}/comments`, { body: 'Po punoj.' });
    ctx.clock.set('2027-01-12T09:00:00Z');
    await manager.patch(`/v1/tasks/${late}`, { status: 'done' });
    // Overdue reminder (t1 was due 2027-01-11) once, not again the next day; again after 3 days.
    await ctx.tick(); await ctx.drain();
    ctx.clock.set('2027-01-13T09:00:00Z');
    await ctx.tick(); await ctx.drain();
    let overdue = (await teacher.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'task_overdue');
    expect(overdue).toHaveLength(1);
    expect(overdue[0].body).toContain('11.01.2027');
    expect((await teacher.get('/v1/notifications')).body.some((n: any) => n.eventType === 'task_assigned')).toBe(true);
    expect((await manager.get('/v1/notifications')).body.some((n: any) => n.eventType === 'task_comment')).toBe(true);
    ctx.clock.set('2027-01-15T09:00:00Z');
    await ctx.tick(); await ctx.drain();
    overdue = (await teacher.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'task_overdue');
    expect(overdue).toHaveLength(2);

    // Finish t1; the weekly report for 11-17 January is written on the first tick of the next week.
    await teacher.patch(`/v1/tasks/${t1.body.id}`, { status: 'done' });
    const current = (await manager.get('/v1/task-reports/current')).body;
    expect(current.weekStart).toBe('2027-01-11');
    expect(current.totals).toMatchObject({ completed: 2, completedLate: 2 });
    ctx.clock.set('2027-01-18T07:00:00Z');
    await ctx.tick(); await ctx.drain(); await ctx.tick(); await ctx.drain();
    const reports = (await manager.get('/v1/task-reports')).body;
    expect(reports.map((r: any) => r.weekStart)).toContain('2027-01-11');
    const r = reports.find((x: any) => x.weekStart === '2027-01-11').data;
    expect(r.totals).toMatchObject({ completed: 2, open: 1, overdue: 0, created: 0 });
    expect(r.objectives[0]).toMatchObject({ done: 1, tasks: 1 });
    const weekly = (await manager.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'tasks_weekly_report');
    expect(weekly.filter((n: any) => n.subject.includes('2027-01-11'))).toHaveLength(1);
    expect((await teacher.get('/v1/task-reports')).status).toBe(403);
  });
});
