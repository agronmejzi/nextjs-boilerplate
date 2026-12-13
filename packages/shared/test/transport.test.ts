import { describe, expect, it } from 'vitest';
import { estimateStops, tripVisible } from '../src/transport';

describe('transport estimates (40)', () => {
  const stops = [{ id: 'a', name: 'A', position: 1, offsetMinutes: 0 }, { id: 'b', name: 'B', position: 2, offsetMinutes: 10 }, { id: 'c', name: 'C', position: 3, offsetMinutes: 25 }];
  const dep = '2027-01-08T09:00:00.000Z';
  it('shifts later stops by the delay at the last stop reached, never earlier than planned', () => {
    expect(estimateStops(dep, stops, {}, null).map((s) => s.estimatedAt)).toEqual(['2027-01-08T09:00:00.000Z', '2027-01-08T09:10:00.000Z', '2027-01-08T09:25:00.000Z']);
    expect(estimateStops(dep, stops, { a: '2027-01-08T09:04:00.000Z' }, dep).map((s) => s.estimatedAt)).toEqual(['2027-01-08T09:04:00.000Z', '2027-01-08T09:14:00.000Z', '2027-01-08T09:29:00.000Z']);
    // Early arrival does not pull estimates forward.
    expect(estimateStops(dep, stops, { a: '2027-01-08T09:00:00.000Z', b: '2027-01-08T09:08:00.000Z' }, dep)[2]!.estimatedAt).toBe('2027-01-08T09:25:00.000Z');
  });
  it('position is visible from 30 minutes before departure to 30 minutes after the end', () => {
    expect(tripVisible(dep, null, new Date('2027-01-08T08:29:00Z'))).toBe(false);
    expect(tripVisible(dep, null, new Date('2027-01-08T08:30:00Z'))).toBe(true);
    expect(tripVisible(dep, '2027-01-08T09:30:00Z', new Date('2027-01-08T10:01:00Z'))).toBe(false);
  });
});
