/** Requirement 44: surveys with anonymity thresholds, end-of-course and periodic surveys, feedback with actions, trends. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { END_OF_COURSE_QUESTIONS } from '@edu/shared';
import { FRIDAY, publishWeekly, setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const STAFF = ['admin@scantech.test', 'manager@scantech.test', 'prizren.manager@scantech.test', 'finance@scantech.test', 'teacher@scantech.test', 'teacher2@scantech.test'];
const QUESTIONS = [
  { id: 'workload', type: 'rating', topic: 'general', text: 'Si e vlerësoni ngarkesën e punës?' },
  { id: 'tools', type: 'choice', topic: 'facility', text: 'Cilat mjete ju mungojnë më shumë?', options: ['Laptopë', 'Projektorë', 'Asnjë'] },
  { id: 'idea', type: 'text', topic: 'general', text: 'Një ide për përmirësim', required: false },
];

describe('quality assurance', () => {
  it('collects anonymous staff answers and shows them only above the threshold', async () => {
    const manager = await ctx.as('manager@scantech.test');
    expect((await (await ctx.as('teacher@scantech.test')).get('/v1/surveys')).status).toBe(403);
    const s = await manager.post('/v1/surveys', { title: 'Anketa e stafit, janar', kind: 'periodic', audience: 'staff', opensOn: FRIDAY, closesOn: '2027-01-20', questions: QUESTIONS });
    expect(s.status).toBe(201);
    expect(s.body.invited).toBe(6);
    const answers = [[4, 'Laptopë', 'Më shumë trajnime'], [5, 'Projektorë', ''], [3, 'Laptopë', 'Orar më fleksibël'], [4, 'Asnjë', 'Kafe më e mirë'], [2, 'Laptopë', 'Më pak letra']];
    for (const [i, email] of STAFF.slice(0, 4).entries()) {
      const c = await ctx.as(email);
      expect((await c.get('/v1/my/surveys')).body.map((x: any) => x.id)).toEqual([s.body.id]);
      const [w, t, idea] = answers[i]!;
      expect((await c.post(`/v1/my/surveys/${s.body.id}/response`, { answers: { workload: w, tools: t, idea } })).status).toBe(201);
      expect((await c.post(`/v1/my/surveys/${s.body.id}/response`, { answers: { workload: w, tools: t } })).body.error.code).toBe('already_responded');
      expect((await c.get('/v1/my/surveys')).body).toHaveLength(0);
    }
    // 4 answers: below the threshold of 5, nothing is shown.
    let r = (await manager.get(`/v1/surveys/${s.body.id}/results`)).body;
    expect(r).toMatchObject({ invited: 6, responses: 4, suppressed: true, questions: null });
    const fifth = await ctx.as(STAFF[4]!);
    expect((await fifth.post(`/v1/my/surveys/${s.body.id}/response`, { answers: { workload: 9, tools: 'Laptopë' } })).body.error.code).toBe('invalid_answers');
    await fifth.post(`/v1/my/surveys/${s.body.id}/response`, { answers: { workload: 2, tools: 'Laptopë', idea: 'Më pak letra' } });
    r = (await manager.get(`/v1/surveys/${s.body.id}/results`)).body;
    expect(r.suppressed).toBe(false);
    expect(r.responseRate).toBe(83);
    expect(r.questions[0].result).toMatchObject({ n: 5, average: 3.6, distribution: [0, 1, 1, 2, 1] });
    expect(r.questions[1].result.counts).toEqual({ Laptopë: 3, Projektorë: 1, Asnjë: 1 });
    // Only 4 people wrote a comment: the comments stay hidden even though the survey passed the threshold.
    expect(r.questions[2].result).toBeNull();
    // Per campus: Prizren has one respondent, so its cell is hidden.
    const prizren = r.byCampus.find((c: any) => c.campus === 'Prizren');
    expect(prizren).toMatchObject({ responses: null, questions: null });
    // Answers are stored without any person; only the day is kept.
    const cols = (await ctx.database.withUser(null, (db) => db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'survey_responses'`))).rows.map((x: any) => x.column_name).sort();
    expect(cols).toEqual(['answers', 'campus_id', 'group_id', 'id', 'org_id', 'submitted_on', 'survey_id', 'teacher_id']);
    // Trends: the whole school has a score this month; Prizren alone is under the threshold.
    const tr = (await manager.get('/v1/quality/trends?months=2')).body;
    const school = tr.rows.find((x: any) => x.campus === null).cells.find((c: any) => c.month === '2027-01');
    expect(school).toMatchObject({ responses: 5, score: 65 });
    expect(tr.rows.find((x: any) => x.campus === 'Prizren').cells.find((c: any) => c.month === '2027-01')).toMatchObject({ responses: null, score: null });
  });

  it('opens end-of-course surveys for learners, keeps instructor feedback private below the threshold, and repeats periodic surveys', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    for (const s of [ids.studentElira, ids.studentDren, ids.studentLuan]) await admin.post(`/v1/students/${s}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    await publishWeekly(admin, { groupId: ids.groupPython, teacherId: ids.teacherArben, roomId: ids.roomA1, weekday: 1, start: '17:00', end: '18:00', from: FRIDAY, to: '2027-01-14' });
    await ctx.tick(); await ctx.drain();
    const list = (await admin.get('/v1/surveys')).body;
    const eoc = list.find((x: any) => x.kind === 'end_of_course');
    // Elira answers with her own account; Dren and Luan have none, so their guardians are asked.
    expect(eoc).toMatchObject({ title: 'Vlerësimi i kursit: Python Fillestar A', teacherName: 'Arben Krasniqi', closesOn: '2027-01-18', invited: 3, status: 'open' });
    await ctx.tick();
    expect((await admin.get('/v1/surveys')).body.filter((x: any) => x.kind === 'end_of_course')).toHaveLength(1);
    const student = await ctx.as('student@scantech.test');
    const mine = (await student.get('/v1/my/surveys')).body;
    expect(mine[0]).toMatchObject({ id: eoc.id, groupName: 'Python Fillestar A' });
    const full = { overall: 5, instructor: 5, clarity: 4, facility: 3, recommend: 10, best: 'Projektet' };
    expect((await student.post(`/v1/my/surveys/${eoc.id}/response`, { answers: full })).status).toBe(201);
    const guardian = await ctx.as('guardian@scantech.test');
    expect((await guardian.post(`/v1/my/surveys/${eoc.id}/response`, { answers: { ...full, instructor: 3 } })).status).toBe(201);
    expect((await guardian.get('/v1/notifications')).body.some((n: any) => n.eventType === 'survey_open')).toBe(true);
    const teacher = await ctx.as('teacher@scantech.test');
    const fb = (await teacher.get('/v1/my/instructor-feedback')).body;
    expect(fb[0]).toMatchObject({ id: eoc.id, responses: null, questions: null });

    // Periodic staff survey: closing it schedules the next round three months later; a scheduled survey opens on its day.
    const p = await admin.post('/v1/surveys', { title: 'Pulsi i stafit', kind: 'periodic', audience: 'staff', opensOn: FRIDAY, closesOn: '2027-01-15', repeatEveryMonths: 3, questions: QUESTIONS.slice(0, 1) });
    expect((await admin.post(`/v1/surveys/${p.body.id}/close`, {})).body.ok).toBe(true);
    const later = await admin.post('/v1/surveys', { title: 'Ambientet', kind: 'facility', audience: 'staff', campusId: ids.campusPrizren, opensOn: '2027-01-09', closesOn: '2027-01-12', questions: QUESTIONS.slice(0, 1) });
    expect(later.body.invited).toBe(0);
    let all = (await admin.get('/v1/surveys')).body;
    expect(all.find((x: any) => x.title === 'Pulsi i stafit' && x.status === 'scheduled')).toMatchObject({ opensOn: '2027-04-08', closesOn: '2027-04-15' });
    ctx.clock.set('2027-01-09T08:00:00Z');
    await ctx.tick();
    all = (await admin.get('/v1/surveys')).body;
    // Prizren staff: the branch manager plus school-wide staff without a campus.
    expect(all.find((x: any) => x.title === 'Ambientet')).toMatchObject({ status: 'open', invited: 6 });
  });

  it('handles anonymous and named feedback with replies and tracked actions', async () => {
    const { ids } = ctx;
    const admin = await ctx.as('admin@scantech.test');
    await admin.post(`/v1/students/${ids.studentDren}/enrollments`, { groupId: ids.groupPython, startDate: FRIDAY });
    const guardian = await ctx.as('guardian@scantech.test');
    const opts = (await guardian.get('/v1/my/feedback/options')).body;
    expect(opts.groups.map((g: any) => g.id)).toEqual([ids.groupPython]);
    const anon = await guardian.post('/v1/feedback', { kind: 'complaint', category: 'facility', groupId: ids.groupPython, subject: 'Salla është e ftohtë', body: 'Në orët e mbrëmjes ngrohja nuk punon dhe fëmijët kanë ftohtë.', anonymous: true });
    expect(anon.status).toBe(201);
    expect(anon.body.number).toBe('F-000001');
    expect((await guardian.get('/v1/my/feedback')).body).toHaveLength(0);
    const student = await ctx.as('student@scantech.test');
    const named = (await student.post('/v1/feedback', { kind: 'suggestion', category: 'instruction', subject: 'Më shumë projekte', body: 'Do të donim më shumë projekte praktike në grup.' })).body;

    const manager = await ctx.as('manager@scantech.test');
    const list = (await manager.get('/v1/feedback')).body;
    expect(list.map((f: any) => f.number)).toEqual(['F-000001', 'F-000002']);
    const a = (await manager.get(`/v1/feedback/${anon.body.id}`)).body;
    expect(a).toMatchObject({ anonymous: true, submitterName: null, submitterRole: 'guardian', campusName: 'Prishtinë', groupName: 'Python Fillestar A', severity: 'medium' });
    expect((await manager.patch(`/v1/feedback/${anon.body.id}`, { reply: 'Faleminderit' })).body.error.code).toBe('anonymous');
    // A corrective action becomes a task for the assignee and moves the complaint to action planned.
    const act = await manager.post(`/v1/feedback/${anon.body.id}/actions`, { title: 'Kontrollo ngrohjen në Sallën 1', assigneeUserId: ids.users.teacher, dueOn: '2027-01-15' });
    expect(act.status).toBe(201);
    const after = (await manager.get(`/v1/feedback/${anon.body.id}`)).body;
    expect(after).toMatchObject({ status: 'action_planned', actions: 1, openActions: 1 });
    expect(after.actionList[0]).toMatchObject({ title: 'Kontrollo ngrohjen në Sallën 1', assignee: 'Arben Krasniqi' });
    const teacher = await ctx.as('teacher@scantech.test');
    expect((await teacher.get('/v1/feedback')).status).toBe(403);
    const task = (await teacher.get('/v1/tasks')).body.find((t: any) => t.title === 'Kontrollo ngrohjen në Sallën 1');
    expect(task.source).toMatchObject({ kind: 'feedback', label: 'F-000001' });
    await teacher.patch(`/v1/tasks/${task.id}`, { status: 'done' });
    expect((await manager.get('/v1/quality/actions')).body[0]).toMatchObject({ number: task.number, status: 'done' });
    expect((await manager.patch(`/v1/feedback/${anon.body.id}`, { status: 'resolved' })).body.error.code).toBe('reason_required');
    await manager.patch(`/v1/feedback/${anon.body.id}`, { status: 'resolved', note: 'Ngrohja u riparua.' });

    // Named suggestion: the reply and status reach the student; internal notes do not.
    await manager.patch(`/v1/feedback/${named.id}`, { status: 'in_review', note: 'Diskuto me Arbenin', reply: 'Faleminderit! Do ta shqyrtojmë në mbledhjen e mësuesve.' });
    const mineNow = (await student.get('/v1/my/feedback')).body;
    expect(mineNow[0]).toMatchObject({ number: 'F-000002', status: 'in_review' });
    expect(mineNow[0].replies.map((x: any) => x.body)).toEqual(['Faleminderit! Do ta shqyrtojmë në mbledhjen e mësuesve.']);
    await ctx.drain();
    expect((await student.get('/v1/notifications')).body.some((n: any) => n.eventType === 'feedback_update')).toBe(true);
    expect((await manager.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'feedback_received')).toHaveLength(2);
    const trends = (await manager.get('/v1/quality/trends?months=1')).body;
    expect(trends.rows.find((x: any) => x.campus === 'Prishtinë').cells[0].feedback).toEqual({ complaint: 1, suggestion: 0, compliment: 0 });
    expect(END_OF_COURSE_QUESTIONS.length).toBe(7);
  });
});
