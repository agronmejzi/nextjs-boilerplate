import { describe, expect, it } from 'vitest';
import { EMPLOYER_TRANSITIONS, EmployerStatusInput, matchScore } from '../src/careers';

describe('career center rules', () => {
  it('matches skills case- and accent-insensitively', () => {
    expect(matchScore(['Python', 'Git', 'Ëxcel'], ['python', 'excel'])).toEqual({ score: 67, matched: ['Python', 'Ëxcel'], missing: ['Git'] });
    expect(matchScore([], ['x']).score).toBe(100);
    expect(matchScore(['SQL'], []).score).toBe(0);
  });
  it('lets employers only move applications forward, and hiring needs a start date', () => {
    expect(EMPLOYER_TRANSITIONS.submitted).not.toContain('hired');
    expect(EMPLOYER_TRANSITIONS.offered).toContain('hired');
    expect(EMPLOYER_TRANSITIONS.hired).toBeUndefined();
    expect(EmployerStatusInput.safeParse({ status: 'hired' }).success).toBe(false);
    expect(EmployerStatusInput.safeParse({ status: 'hired', startDate: '2027-02-01' }).success).toBe(true);
  });
});
