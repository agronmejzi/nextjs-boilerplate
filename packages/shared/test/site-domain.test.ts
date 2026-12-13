import { describe, expect, it } from 'vitest';
import { DomainInput } from '../src/site';

describe('custom domains (47)', () => {
  it('accepts school domains and refuses hosting-provider domains', () => {
    expect(DomainInput.parse({ domain: 'WWW.Scantech-Academy.com' }).domain).toBe('www.scantech-academy.com');
    for (const domain of ['nextjs-boilerplate-abc.vercel.app', 'edu-platform-api.onrender.com']) {
      expect(DomainInput.safeParse({ domain }).success).toBe(false);
    }
  });
});
