import { describe, expect, it } from 'vitest';
import { ageOn, fitsAvailability, renderContract } from '../src';

describe('online enrollment helpers', () => {
  it('counts whole years, turning a year older on the birthday', () => {
    expect(ageOn('2009-03-10', '2027-03-09')).toBe(17);
    expect(ageOn('2009-03-10', '2027-03-10')).toBe(18);
    expect(ageOn('2008-02-29', '2026-02-28')).toBe(17);
  });
  it('matches a group only when every weekly class fits the availability', () => {
    const slots = [{ weekday: 1, start: '17:00', end: '19:00' }, { weekday: 3, start: '17:00', end: '19:00' }];
    expect(fitsAvailability(slots, [{ weekday: 1, from: '16:00', to: '20:00' }, { weekday: 3, from: '17:00', to: '19:00' }])).toBe(true);
    expect(fitsAvailability(slots, [{ weekday: 1, from: '16:00', to: '20:00' }])).toBe(false);
    expect(fitsAvailability(slots, [{ weekday: 1, from: '17:30', to: '20:00' }, { weekday: 3, from: '17:00', to: '19:00' }])).toBe(false);
    expect(fitsAvailability(slots, [])).toBe(false);
  });
  it('fills known placeholders and leaves unknown ones visible', () => {
    expect(renderContract('{student} pays {fee} by {missing}', { student: 'Lira', fee: '300,00 EUR' })).toBe('Lira pays 300,00 EUR by {missing}');
  });
});
