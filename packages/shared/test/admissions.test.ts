import { describe, expect, it } from 'vitest';
import { LeadUpdateInput, normalizeEmail, normalizePhone, PublicLeadInput } from '../src';

describe('admissions helpers', () => {
  it('normalizes Kosovo and international phone numbers to digits', () => {
    expect(normalizePhone('044 123 456')).toBe('38344123456');
    expect(normalizePhone('+383 (44) 123-456')).toBe('38344123456');
    expect(normalizePhone('00383 44 123 456')).toBe('38344123456');
    expect(normalizePhone('+49 151 2345678')).toBe('491512345678');
    expect(normalizePhone('12')).toBeNull();
    expect(normalizeEmail('  Arta@Example.TEST ')).toBe('arta@example.test');
  });
  it('requires consent and a contact on the public form, and a reason for lost leads', () => {
    const base = { formKey: 'k'.repeat(20), firstName: 'Arta', consentContact: true };
    expect(PublicLeadInput.safeParse({ ...base, phone: '044 1' }).success).toBe(true);
    expect(PublicLeadInput.safeParse(base).success).toBe(false);
    expect(PublicLeadInput.safeParse({ ...base, phone: '044123456', consentContact: false }).success).toBe(false);
    expect(LeadUpdateInput.safeParse({ stage: 'lost' }).success).toBe(false);
    expect(LeadUpdateInput.safeParse({ stage: 'lost', lostReason: 'Çmimi' }).success).toBe(true);
  });
});
