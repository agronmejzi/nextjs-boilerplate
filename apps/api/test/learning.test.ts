/** Requirement 07: lessons, assignments, quizzes, rubrics, draft grades, publication and corrections. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRIDAY, publishWeekly, setup, teachClass, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const PDF = Buffer.from('%PDF-1.4\n% synthetic test file\n').toString('base64');

/** Elira and Dren in Python Fillestar A taught by Arben on Fridays. */
async function classroom() {
  const admin = await ctx.as('admin@scantech.test');
  for (const s of [ctx.ids.studentElira, ctx.ids.studentDren]) {
    const r = await admin.post(`/v1/students/${s}/enrollments`, { groupId: ctx.ids.groupPython, startDate: FRIDAY });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }
  const { occurrences } = await publishWeekly(admin, {
    groupId: ctx.ids.groupPython, teacherId: ctx.ids.teacherArben, roomId: ctx.ids.roomA1, weekday: 5, start: '17:00', end: '20:00', from: FRIDAY, to: '2027-01-29',
  });
  return {
    admin, occurrences,
    teacher: await ctx.as('teacher@scantech.test'),
    student: await ctx.as('student@scantech.test'),
    guardian: await ctx.as('guardian@scantech.test'),
  };
}

describe('learning and assessment', () => {
  it('limits teachers to their own groups and shows students only published lessons', async () => {
    const { admin, teacher, student, guardian } = await classroom();
    const groups = (await teacher.get('/v1/learning/groups')).body;
    expect(groups.map((g: any) => g.id)).toEqual([ctx.ids.groupPython]);
    // Vesa does not teach this group.
    const vesa = await ctx.as('teacher2@scantech.test');
    expect((await vesa.post(`/v1/groups/${ctx.ids.groupPython}/lessons`, { title: 'X' })).status).toBe(403);
    expect((await vesa.get(`/v1/groups/${ctx.ids.groupPython}/learning`)).status).toBe(403);
    // Built-in scales exist for every school.
    const scales = (await teacher.get('/v1/grading-scales')).body;
    expect(scales.map((s: any) => s.name)).toContain('Notat 1–5');
    expect(scales.find((s: any) => s.isDefault)).toMatchObject({ minValue: 1, maxValue: 5, passValue: 2 });
    expect((await teacher.post('/v1/grading-scales', { name: 'X', kind: 'numeric', minValue: 1, maxValue: 10, passValue: 5 })).status).toBe(403);
    expect((await admin.post('/v1/grading-scales', { name: 'Notat 1–10', kind: 'numeric', minValue: 1, maxValue: 10, passValue: 5 })).status).toBe(201);

    const draft = await teacher.post(`/v1/groups/${ctx.ids.groupPython}/lessons`, { title: 'Ciklet for', body: 'Shembuj me range()' });
    const pub = await teacher.post(`/v1/groups/${ctx.ids.groupPython}/lessons`, { title: 'Variablat', body: 'Llojet e të dhënave', publish: true });
    expect(draft.status).toBe(201);
    const file = await teacher.post(`/v1/lessons/${pub.body.id}/files`, { filename: 'variablat.pdf', contentType: 'application/pdf', dataBase64: PDF });
    expect(file.status).toBe(201);
    // Declared type must match the content.
    expect((await teacher.post(`/v1/lessons/${pub.body.id}/files`, { filename: 'x.png', contentType: 'image/png', dataBase64: PDF })).status).toBe(400);

    const mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.lessons.map((l: any) => l.title)).toEqual(['Variablat']);
    expect(mine.lessons[0].files).toHaveLength(1);
    const link = await student.post(`/v1/learning-files/${file.body.id}/link`, {});
    expect(link.status).toBe(200);
    const dl = await ctx.app.inject({ method: 'GET', url: link.body.url });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect((await guardian.get(`/v1/students/${ctx.ids.studentElira}/learning`)).status).toBe(200);
    // Another family, another student's record, and another school cannot read it.
    const guardian2 = await ctx.as('guardian2@scantech.test');
    expect((await guardian2.get(`/v1/students/${ctx.ids.studentElira}/learning`)).status).toBe(403);
    expect((await student.get(`/v1/students/${ctx.ids.studentDren}/learning`)).status).toBe(403);
    expect((await guardian2.post(`/v1/learning-files/${file.body.id}/link`, {})).status).toBe(404);
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.get(`/v1/groups/${ctx.ids.groupPython}/learning`)).status).toBe(404);
    expect((await other.post(`/v1/learning-files/${file.body.id}/link`, {})).status).toBe(404);
  });

  it('runs homework with a rubric from submission to draft, publication and correction', async () => {
    const { teacher, student, guardian } = await classroom();
    const hw = await teacher.post(`/v1/groups/${ctx.ids.groupPython}/assessments`, {
      kind: 'homework', title: 'Kalkulatori', instructions: 'Shkruani një kalkulator', dueAt: '2027-01-12T22:00:00Z', weight: 2,
      rubric: [{ id: 'logic', title: 'Logjika', maxPoints: 6 }, { id: 'style', title: 'Stili', maxPoints: 2 }], publish: true,
    });
    expect(hw.status).toBe(201);
    await ctx.drain();
    const hwNotes = (await guardian.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'homework_assigned');
    expect(hwNotes.length).toBeGreaterThanOrEqual(2); // one per child (Elira and Dren), in-app at least
    expect(hwNotes[0].body).toContain('Python Fillestar A');

    // Editing after creation (07): a new date tells the families again; students cannot edit.
    expect((await student.patch(`/v1/assessments/${hw.body.id}`, { title: 'x' })).status).toBe(403);
    expect((await teacher.patch(`/v1/assessments/${hw.body.id}`, {})).status).toBe(400);
    const moved = await teacher.patch(`/v1/assessments/${hw.body.id}`, { dueAt: '2027-01-12T21:00:00Z', instructions: 'Shkruani një kalkulator me Python' });
    expect(moved.body).toMatchObject({ changed: ['dueAt', 'instructions'], notified: true });
    await ctx.drain();
    expect((await guardian.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'homework_assigned').length).toBe(hwNotes.length * 2);

    // Guardians cannot hand in work for the child; students only for themselves.
    expect((await guardian.post(`/v1/assessments/${hw.body.id}/submissions`, { body: 'x' })).status).toBe(403);
    expect((await student.post(`/v1/assessments/${hw.body.id}/submissions`, {})).status).toBe(400);
    ctx.clock.set('2027-01-12T23:30:00Z');
    const sub = await student.post(`/v1/assessments/${hw.body.id}/submissions`, {
      body: 'Kodi im', files: [{ filename: 'kalkulatori.pdf', contentType: 'application/pdf', dataBase64: PDF }],
    });
    expect(sub.status).toBe(201);
    expect(sub.body.late).toBe(true);

    const book = (await teacher.get(`/v1/assessments/${hw.body.id}/gradebook`)).body;
    const elira = book.rows.find((r: any) => r.studentId === ctx.ids.studentElira);
    expect(elira).toMatchObject({ submissionBody: 'Kodi im', late: true });
    expect(elira.submissionFiles).toHaveLength(1);
    // The teacher can open the student's file; the other family cannot.
    expect((await teacher.post(`/v1/learning-files/${elira.submissionFiles[0].id}/link`, {})).status).toBe(200);
    expect((await (await ctx.as('guardian2@scantech.test')).post(`/v1/learning-files/${elira.submissionFiles[0].id}/link`, {})).status).toBe(404);

    // Rubric 6/8 on the 1–5 scale = 1 + 0.75 × 4 = 4.
    expect((await teacher.post(`/v1/assessments/${hw.body.id}/grades`, { grades: [{ studentId: ctx.ids.studentElira, rubricScores: { logic: 9, style: 1 } }] })).status).toBe(400);
    const d = await teacher.post(`/v1/assessments/${hw.body.id}/grades`, { grades: [
      { studentId: ctx.ids.studentElira, rubricScores: { logic: 5, style: 1 }, feedback: 'Punë e mirë' },
      { studentId: ctx.ids.studentDren, excused: true },
    ] });
    expect(d.status).toBe(200);
    expect((await teacher.post(`/v1/assessments/${hw.body.id}/grades`, { grades: [{ studentId: ctx.ids.studentLuan, rubricScores: { logic: 1, style: 1 } }] })).status).toBe(400);
    // Drafts stay invisible to the family.
    let mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.assessments[0]).toMatchObject({ status: 'submitted', grade: null });

    ctx.clock.set('2027-01-13T15:00:00Z');
    const pub = await teacher.post(`/v1/assessments/${hw.body.id}/grades/publish`, {});
    expect(pub.body.published).toBe(2);
    await ctx.drain();
    mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.assessments[0].grade).toMatchObject({ score: 4, label: 'Shumë mirë', passed: true, feedback: 'Punë e mirë', corrected: false });
    expect(mine.subjects[0].average).toMatchObject({ percent: 75, onDefaultScale: 4, gradedCount: 1 });
    const gradeNotes = (await guardian.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'grade_published');
    // Only Elira's grade is announced (Dren was excused); the message carries no score.
    expect(gradeNotes.length).toBeGreaterThan(0);
    expect(gradeNotes.every((n: any) => n.subject.includes('Elira'))).toBe(true);
    expect(gradeNotes[0].body).not.toContain('4');
    const report = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/daily-report?date=2027-01-13`)).body;
    expect(report.grades.items).toEqual([expect.objectContaining({ title: 'Kalkulatori', score: 4 })]);

    // A published grade cannot be overwritten as a draft or a resubmission.
    expect((await teacher.post(`/v1/assessments/${hw.body.id}/grades`, { grades: [{ studentId: ctx.ids.studentElira, rubricScores: { logic: 6, style: 2 } }] })).status).toBe(409);
    expect((await student.post(`/v1/assessments/${hw.body.id}/submissions`, { body: 'v2' })).status).toBe(409);
    const gradeId = book.rows.find((r: any) => r.studentId === ctx.ids.studentElira).gradeId
      ?? (await teacher.get(`/v1/assessments/${hw.body.id}/gradebook`)).body.rows.find((r: any) => r.studentId === ctx.ids.studentElira).gradeId;
    expect((await teacher.post(`/v1/grades/${gradeId}/correction`, { rubricScores: { logic: 6, style: 2 } })).status).toBe(400); // reason required
    const corr = await teacher.post(`/v1/grades/${gradeId}/correction`, { rubricScores: { logic: 6, style: 2 }, feedback: 'Rishikuar', reason: 'Kriteri i stilit u vlerësua gabim' });
    expect(corr.body).toMatchObject({ version: 2, score: 5 });
    await ctx.drain();
    mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.assessments[0].grade).toMatchObject({ score: 5, corrected: true, version: 2 });
    const corrNote = (await guardian.get('/v1/notifications')).body.find((n: any) => n.eventType === 'grade_corrected');
    expect(corrNote.body).toContain('Kriteri i stilit u vlerësua gabim');
    const history = (await teacher.get(`/v1/assessments/${hw.body.id}/gradebook`)).body.rows.find((r: any) => r.studentId === ctx.ids.studentElira).history;
    expect(history.map((h: any) => [h.action, h.score])).toEqual([['drafted', 4], ['published', 4], ['corrected', 5]]);
    // Cancelling is no longer possible once grades are out.
    expect((await teacher.post(`/v1/assessments/${hw.body.id}/cancel`, {})).status).toBe(409);
    // So is changing the weight; the title can still be fixed.
    expect((await teacher.patch(`/v1/assessments/${hw.body.id}`, { weight: 3 })).body.error.code).toBe('grades_published');
    expect((await teacher.patch(`/v1/assessments/${hw.body.id}`, { title: 'Kalkulatori (Python)' })).body).toMatchObject({ changed: ['title'], notified: false });
  });

  it('marks quizzes from the question bank as drafts without revealing answers', async () => {
    const { admin, teacher, student, guardian, occurrences } = await classroom();
    const programId = (await teacher.get('/v1/learning/groups')).body[0].programId;
    const q1 = await teacher.post('/v1/question-bank', { programId, topic: 'Bazat', kind: 'single_choice', prompt: 'print(2**3)?', options: ['6', '8', '9'], correct: [1], points: 2 });
    const q2 = await teacher.post('/v1/question-bank', { programId, topic: 'Bazat', kind: 'multiple_choice', prompt: 'Lloje të pandryshueshme?', options: ['list', 'tuple', 'str'], correct: [1, 2], points: 2 });
    const q3 = await teacher.post('/v1/question-bank', { programId, topic: 'Bazat', kind: 'short_text', prompt: 'Fjala kyçe për funksion?', correct: ['def'], points: 1 });
    expect([q1.status, q2.status, q3.status]).toEqual([201, 201, 201]);
    expect((await teacher.post('/v1/question-bank', { programId, kind: 'single_choice', prompt: 'x', options: ['a', 'b'], correct: [0, 1] })).status).toBe(400);
    expect((await student.get('/v1/question-bank')).status).toBe(403);

    const quiz = await teacher.post(`/v1/groups/${ctx.ids.groupPython}/assessments`, {
      kind: 'quiz', title: 'Kuiz 1', scheduledAt: '2027-01-15T16:00:00Z', dueAt: '2027-01-15T19:00:00Z',
      scaleId: (await teacher.get('/v1/grading-scales')).body.find((s: any) => s.kind === 'percentage').id,
      questions: [{ questionId: q1.body.id }, { questionId: q2.body.id }, { questionId: q3.body.id, points: 1 }], publish: true,
    });
    expect(quiz.status).toBe(201);
    await ctx.drain();
    expect((await guardian.get('/v1/notifications')).body.some((n: any) => n.eventType === 'test_scheduled' && n.body.includes('Python Fillestar A'))).toBe(true);
    const daily = (await guardian.get(`/v1/students/${ctx.ids.studentElira}/daily-report?date=2027-01-14`)).body;
    expect(daily.homework.items.map((h: any) => h.title)).toContain('Kuiz 1');

    const paper = (await student.get(`/v1/assessments/${quiz.body.id}/quiz`)).body;
    expect(paper.questions).toHaveLength(3);
    expect(JSON.stringify(paper)).not.toContain('correct');
    expect((await guardian.get(`/v1/assessments/${quiz.body.id}/quiz`)).status).toBe(403);

    ctx.clock.set('2027-01-15T16:30:00Z');
    const sub = await student.post(`/v1/assessments/${quiz.body.id}/submissions`, {
      answers: { [q1.body.id]: [1], [q2.body.id]: [2], [q3.body.id]: 'function' },
    });
    expect(sub.status).toBe(201);
    expect(sub.body).toMatchObject({ autoMarked: true, needsReview: true, late: false });
    const row = (await teacher.get(`/v1/assessments/${quiz.body.id}/gradebook`)).body.rows.find((r: any) => r.studentId === ctx.ids.studentElira);
    // 2 of 5 points = 40 %. Draft only, flagged for review of the free-text answer.
    expect(row).toMatchObject({ score: 40, status: 'draft', autoGraded: true, needsReview: true, autoPoints: 2 });
    expect((await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body.assessments[0].grade).toBeNull();

    // Teacher accepts the answer after review and publishes.
    await teacher.post(`/v1/assessments/${quiz.body.id}/grades`, { grades: [{ studentId: ctx.ids.studentElira, score: 60, feedback: 'Pranuar pas rishikimit' }] });
    await teacher.post(`/v1/assessments/${quiz.body.id}/grades/publish`, { studentIds: [ctx.ids.studentElira] });
    const mine = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body;
    expect(mine.assessments.find((a: any) => a.id === quiz.body.id).grade).toMatchObject({ score: 60, passed: true });
    // Attendance joins the learning record for the certificate rule.
    await teachClass(ctx, teacher, occurrences[0], { attendance: [{ studentId: ctx.ids.studentElira, status: 'present' }] });
    const after = (await student.get(`/v1/students/${ctx.ids.studentElira}/learning`)).body.subjects[0];
    expect(after.attendanceRate).toBe(10000);
    expect(after.average.percent).toBe(60);
    expect(after.certificate).toMatchObject({ attendanceOk: true, gradesOk: true, eligible: true });

    const dash = (await admin.get('/v1/dashboard?from=2027-01-01&to=2027-01-31')).body;
    expect(dash.metrics.find((m: any) => m.key === 'academic_performance')).toMatchObject({ value: 6000, detail: { grades: 1, passed: 1 }, link: '/app/learning' });
  });
});
