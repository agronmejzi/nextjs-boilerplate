import { describe, expect, it } from 'vitest';
import { nextDue, taskProgress } from '../src/tasks';

describe('tasks', () => {
  it('schedules the next occurrence from the previous due date and skips missed ones', () => {
    expect(nextDue('2027-01-04', { freq: 'weekly', interval: 1 }, '2027-01-05')).toBe('2027-01-11');
    expect(nextDue('2027-01-04', { freq: 'weekly', interval: 1 }, '2027-01-20')).toBe('2027-01-25');
    expect(nextDue('2027-01-31', { freq: 'monthly', interval: 1 }, '2027-01-31')).toBe('2027-02-28');
    expect(nextDue('2027-01-04', { freq: 'daily', interval: 2 }, '2027-01-04')).toBe('2027-01-06');
  });
  it('derives progress from the checklist when there is one', () => {
    expect(taskProgress({ status: 'in_progress', progress: 10, checklist: [{ done: true }, { done: false }, { done: true }, { done: false }] })).toBe(50);
    expect(taskProgress({ status: 'in_progress', progress: 30, checklist: [] })).toBe(30);
    expect(taskProgress({ status: 'done', progress: 0, checklist: [{ done: false }] })).toBe(100);
  });
});
