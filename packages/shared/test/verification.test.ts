import { describe, expect, it } from 'vitest';
import { distanceM, evaluateVerification, ipInNetworks } from '../src/verification';

const campus = { latitude: 42.6629, longitude: 21.1655, radiusM: 150 };
const base = { roomCode: 'AB12CD34', campus, networks: ['85.94.10.0/24'], ip: '85.94.10.77' };

describe('session verification', () => {
  it('passes when any configured method passes; keeps only results, not coordinates', () => {
    const r = evaluateVerification({ ...base, methods: ['room_qr', 'location'] }, { roomCode: 'ab12cd34' });
    expect(r.verified).toBe(true);
    expect(r.results).toEqual([{ method: 'room_qr', ok: true, detail: 'code' }, { method: 'location', ok: false, detail: 'no_location' }]);
    expect(JSON.stringify(r)).not.toContain('42.66');
  });
  it('location within the radius passes, far away or imprecise fails', () => {
    expect(distanceM({ lat: 42.6629, lng: 21.1655 }, { lat: 42.6635, lng: 21.1660 })).toBeLessThan(100);
    const near = evaluateVerification({ ...base, methods: ['location'] }, { location: { lat: 42.6635, lng: 21.166, accuracy: 20 } });
    expect(near.verified).toBe(true);
    expect(near.results[0]!.detail).toMatch(/^\d+0m$/);
    expect(evaluateVerification({ ...base, methods: ['location'] }, { location: { lat: 42.67, lng: 21.2 } }).verified).toBe(false);
    expect(evaluateVerification({ ...base, methods: ['location'] }, { location: { lat: 42.6629, lng: 21.1655, accuracy: 900 } }).results[0]!.detail).toBe('imprecise');
  });
  it('network: IPv4 CIDR and exact addresses', () => {
    expect(ipInNetworks('85.94.10.77', ['85.94.10.0/24'])).toBe(true);
    expect(ipInNetworks('::ffff:85.94.10.77', ['85.94.10.0/24'])).toBe(true);
    expect(ipInNetworks('85.94.11.1', ['85.94.10.0/24'])).toBe(false);
    expect(ipInNetworks('2001:db8::1', ['2001:db8::1'])).toBe(true);
    expect(evaluateVerification({ ...base, methods: ['network'] }, {}).verified).toBe(true);
    expect(evaluateVerification({ ...base, ip: '1.2.3.4', methods: ['network', 'room_qr'] }, { roomCode: 'WRONG' }).verified).toBe(false);
  });
});
