import { describe, expect, it } from 'vitest';
import { MorningReportSettings, suggestActions } from '../src/morning';

describe('morning report', () => {
  it('suggests actions from the numbers, urgent first, skipping sections the reader cannot see', () => {
    const base = {
      day: '2027-01-11', yesterday: '2027-01-10', generatedAt: '', students: { active: 10, newEnrollments: 1, withdrawals: 0 },
      today: { classes: 4, firstStart: null, lastEnd: null, cancelled: 0, uncovered: 1 }, staffing: null,
      pending: { teachingApprovals: 3, leaveRequests: null, hrCases: null, feedback: 0, supportFlags: 2, overdueTasks: null },
    };
    const a = suggestActions({ ...base, money: null, admissions: { newLeads: 2, openLeads: 9, followUpsToday: 5, applicationsToReview: 0 } });
    expect(a.map((x) => x.key)).toEqual(['uncovered_classes', 'follow_ups', 'approvals', 'support_flags']);
    expect(suggestActions({ ...base, money: null, admissions: null, today: { ...base.today, uncovered: 0 } }).map((x) => x.key)).toEqual(['approvals', 'support_flags']);
    expect(MorningReportSettings.safeParse({ enabled: true, time: '8:00', roles: ['manager'] }).success).toBe(false);
  });
});
