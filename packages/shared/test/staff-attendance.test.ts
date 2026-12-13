import { describe, expect, it } from 'vitest';
import { computeShiftDay, replayShift, teachingIntervals, type ShiftEventLike } from '../src/staff-attendance';

const t = (hhmm: string) => Date.parse(`2027-01-11T${hhmm}:00Z`);
const ev = (kind: ShiftEventLike['kind'], hhmm: string): ShiftEventLike => ({ kind, at: t(hhmm) });

describe('staff shift day', () => {
  it('breaks and personal exits are unpaid, errands are paid; late and early measured against plan', () => {
    const day = computeShiftDay({
      events: [
        ev('check_in', '08:12'), ev('break_start', '12:00'), ev('break_end', '12:30'),
        ev('exit_personal', '13:00'), ev('return', '13:20'), ev('exit_errand', '14:00'), ev('return', '15:00'),
        ev('check_out', '15:40'),
      ],
      contractedMinutes: 480, plannedStart: t('08:00'), plannedEnd: t('16:00'), graceMinutes: 5, teaching: [], now: t('20:00'),
    });
    // 08:12-15:40 = 448 min, minus 30 break, minus 20 personal = 398 (errand 60 included)
    expect(day.workedMinutes).toBe(398);
    expect(day.breakMinutes).toBe(30);
    expect(day.personalMinutes).toBe(20);
    expect(day.errandMinutes).toBe(60);
    expect(day.lateMinutes).toBe(12);
    expect(day.earlyDepartureMinutes).toBe(20);
    expect(day.differenceMinutes).toBe(398 - 480);
    expect(day.overtimeMinutes).toBe(0);
    expect(day.open).toBe(false);
  });

  it('lateness inside the grace period is not reported', () => {
    const day = computeShiftDay({
      events: [ev('check_in', '08:04'), ev('check_out', '16:00')],
      contractedMinutes: 480, plannedStart: t('08:00'), plannedEnd: t('16:00'), graceMinutes: 5, teaching: [], now: t('20:00'),
    });
    expect(day.lateMinutes).toBe(0);
  });

  it('teaching inside the shift is counted once and never becomes shift overtime', () => {
    const teaching = teachingIntervals(
      [{ type: 'start', at: t('16:00') }, { type: 'pause', at: t('16:45') }, { type: 'resume', at: t('17:00') }, { type: 'end', at: t('18:00') }],
      t('20:00'),
    );
    const day = computeShiftDay({
      events: [ev('check_in', '08:00'), ev('check_out', '18:00')],
      contractedMinutes: 480, plannedStart: t('08:00'), plannedEnd: t('16:00'), graceMinutes: 5, teaching, now: t('20:00'),
    });
    expect(day.workedMinutes).toBe(600);
    expect(day.teachingOverlapMinutes).toBe(105);
    expect(day.shiftMinutes).toBe(495);
    expect(day.overtimeMinutes).toBe(15);
  });

  it('an open shift is measured to now, flagged open and claims no overtime', () => {
    const day = computeShiftDay({
      events: [ev('check_in', '08:00')],
      contractedMinutes: 60, graceMinutes: 5, teaching: [], now: t('10:00'),
    });
    expect(day.open).toBe(true);
    expect(day.workedMinutes).toBe(120);
    expect(day.overtimeMinutes).toBe(0);
  });

  it('impossible orders are rejected', () => {
    expect(replayShift([ev('break_start', '08:00')])).toBeNull();
    expect(replayShift([ev('check_in', '08:00'), ev('check_in', '09:00')])).toBeNull();
    expect(replayShift([ev('check_in', '08:00'), ev('exit_personal', '09:00'), ev('check_out', '10:00')])).toBeNull();
    expect(computeShiftDay({ events: [ev('return', '08:00')], contractedMinutes: 480, graceMinutes: 5, teaching: [], now: t('09:00') }).invalid).toBe(true);
  });
});
