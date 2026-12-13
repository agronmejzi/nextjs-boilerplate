import { describe, expect, it } from 'vitest';
import { evaluateSupport, type SupportFacts } from '../src/support';

const empty: SupportFacts = { attendance: [], results: [], missing: [], lateSubmissions: [] };
const today = '2027-03-31';

describe('student support signals', () => {
  it('flags repeated absences in the window with the records as evidence, and respects corrections', () => {
    const attendance = ['2027-03-05', '2027-03-12', '2027-03-19', '2027-02-01'].map((d, i) => ({ id: `r${i}`, date: d, status: 'absent' as const, label: 'Python A' }));
    const hits = evaluateSupport({ ...empty, attendance }, today);
    expect(hits.map((h) => h.signal)).toEqual(['repeated_absences']);
    expect(hits[0]!.evidence.map((e) => e.id)).toEqual(['r0', 'r1', 'r2']);
    expect(evaluateSupport({ ...empty, attendance }, today, undefined, new Set(['r1']))).toEqual([]);
  });

  it('flags a clear drop in results but not a single bad mark', () => {
    const r = (d: string, p: number) => ({ id: d, date: d, percent: p, label: 'Test' });
    const falling = [r('2027-01-10', 85), r('2027-01-20', 80), r('2027-02-01', 90), r('2027-02-15', 85), r('2027-03-01', 60), r('2027-03-20', 65)];
    expect(evaluateSupport({ ...empty, results: falling }, today)[0]).toMatchObject({ signal: 'declining_results', summary: { earlier: 85, recent: 63 } });
    const oneBad = [r('2027-01-10', 85), r('2027-01-20', 80), r('2027-02-01', 90), r('2027-03-01', 85), r('2027-03-20', 70)];
    expect(evaluateSupport({ ...empty, results: oneBad }, today)).toEqual([]);
  });

  it('flags missing work and a rise in lateness only against the earlier window', () => {
    const missing = [{ id: 'a1', date: '2027-03-10', label: 'Detyra 1' }, { id: 'a2', date: '2027-03-24', label: 'Detyra 2' }];
    const late = (d: string, i: number) => ({ id: `l${i}`, date: d, status: 'late' as const, label: 'Python A' });
    const lateNow = ['2027-03-10', '2027-03-17', '2027-03-24'].map(late);
    const hits = evaluateSupport({ ...empty, missing, attendance: lateNow }, today);
    expect(hits.map((h) => h.signal)).toEqual(['missing_assignments', 'engagement_change']);
    const always = [...lateNow, ...['2027-02-10', '2027-02-17'].map((d, i) => late(d, 10 + i))];
    expect(evaluateSupport({ ...empty, attendance: always }, today).map((h) => h.signal)).toEqual([]);
  });
});
