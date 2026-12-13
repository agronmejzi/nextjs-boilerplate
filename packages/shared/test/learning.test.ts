import { describe, expect, it } from 'vitest';
import { autoMark, DEFAULT_SCALES, pointsToScore, validScore, weightedAverage, type Scale } from '../src/learning';

const oneToFive = DEFAULT_SCALES[0] as Scale;
const percent = DEFAULT_SCALES[1] as Scale;
const passFail = DEFAULT_SCALES[2] as Scale;

describe('grading rules', () => {
  it('validates scores against range and step', () => {
    expect(validScore(4, oneToFive)).toBe(true);
    expect(validScore(4.5, oneToFive)).toBe(false);
    expect(validScore(6, oneToFive)).toBe(false);
    expect(validScore(73, percent)).toBe(true);
  });

  it('converts points to each scale', () => {
    expect(pointsToScore(6, 8, oneToFive)).toBe(4);
    expect(pointsToScore(8, 8, oneToFive)).toBe(5);
    expect(pointsToScore(0, 8, oneToFive)).toBe(1);
    expect(pointsToScore(2, 5, percent)).toBe(40);
    expect(pointsToScore(4, 5, passFail)).toBe(1);
    expect(pointsToScore(2, 5, passFail)).toBe(0);
  });

  it('averages across scales by weight and never invents a zero', () => {
    expect(weightedAverage([])).toBeNull();
    // 4 on 1–5 = 0.75 (weight 2), 50 % = 0.5 (weight 1) → (1.5 + 0.5) / 3
    expect(weightedAverage([{ value: 4, scale: oneToFive, weight: 2 }, { value: 50, scale: percent, weight: 1 }])).toEqual({ fraction: 0.6667, count: 2 });
    expect(weightedAverage([{ value: 4, scale: oneToFive, weight: 0 }])).toBeNull();
  });

  it('marks choice questions exactly and leaves unmatched text for review', () => {
    const qs = [
      { id: 'a', kind: 'single_choice' as const, correct: [1], points: 2 },
      { id: 'b', kind: 'multiple_choice' as const, correct: [1, 2], points: 2 },
      { id: 'c', kind: 'short_text' as const, correct: ['def'], points: 1 },
    ];
    expect(autoMark(qs, { a: [1], b: [2, 1], c: '  DEF ' })).toMatchObject({ earned: 5, max: 5, needsReview: false });
    expect(autoMark(qs, { a: [0], b: [1], c: 'function' })).toMatchObject({ earned: 0, needsReview: true, perQuestion: { a: 0, b: 0, c: null } });
    expect(autoMark(qs, {})).toMatchObject({ earned: 0, needsReview: false });
  });
});
