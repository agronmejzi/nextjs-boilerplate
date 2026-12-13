import { describe, expect, it } from 'vitest';
import { aggregateQuestion, END_OF_COURSE_QUESTIONS, SurveyInput, validateAnswers } from '../src/quality';

const q = (id: string) => END_OF_COURSE_QUESTIONS.find((x) => x.id === id)!;

describe('quality surveys', () => {
  it('hides answers below the anonymity threshold and aggregates above it', () => {
    expect(aggregateQuestion(q('overall'), [5, 4, 4, 3], 5)).toBeNull();
    // A school cannot lower the floor below 3.
    expect(aggregateQuestion(q('overall'), [5, 4], 1)).toBeNull();
    expect(aggregateQuestion(q('overall'), [5, 4, 4, 3, 5], 5)).toEqual({ id: 'overall', type: 'rating', n: 5, average: 4.2, distribution: [0, 0, 1, 2, 2] });
    expect(aggregateQuestion(q('recommend'), [10, 9, 8, 6, 3], 5)).toMatchObject({ nps: 0, promoters: 2, passives: 1, detractors: 2 });
    const text = aggregateQuestion(q('best'), ['Projektet', '', 'Mësuesi', 'Ritmi', 'Ambienti', 'Shembujt'], 5);
    expect(text).toMatchObject({ n: 5, comments: ['Ambienti', 'Mësuesi', 'Projektet', 'Ritmi', 'Shembujt'] });
  });

  it('validates answers and survey definitions', () => {
    const r = validateAnswers(END_OF_COURSE_QUESTIONS, { overall: 6, instructor: 4, clarity: 4, facility: 3 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['overall: 1-5', 'recommend: required']);
    const ok = validateAnswers(END_OF_COURSE_QUESTIONS, { overall: 5, instructor: 4, clarity: 4, facility: 3, recommend: 9, best: '  Projektet ' });
    expect(ok).toEqual({ ok: true, answers: { overall: 5, instructor: 4, clarity: 4, facility: 3, recommend: 9, best: 'Projektet' } });
    const base = { title: 'Anketa', kind: 'custom', audience: 'learners', opensOn: '2027-01-10', closesOn: '2027-01-20' };
    expect(SurveyInput.safeParse({ ...base, questions: [{ id: 'a', type: 'choice', text: 'Zgjidh', options: ['Po'] }] }).success).toBe(false);
    expect(SurveyInput.safeParse({ ...base, minResponses: 2, questions: END_OF_COURSE_QUESTIONS }).success).toBe(false);
    expect(SurveyInput.safeParse({ ...base, closesOn: '2027-01-01', questions: END_OF_COURSE_QUESTIONS }).success).toBe(false);
    expect(SurveyInput.parse({ ...base, questions: END_OF_COURSE_QUESTIONS }).minResponses).toBe(5);
  });
});
