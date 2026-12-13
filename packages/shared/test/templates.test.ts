import { describe, expect, it } from 'vitest';
import { effectiveTemplate, guardianExpected, TEMPLATES, TEMPLATE_CODES } from '../src/templates';

describe('institution templates (50)', () => {
  it('every template code is defined once, professional academy is the ready one, overrides apply per locale', () => {
    expect(TEMPLATES.map((t) => t.code).sort()).toEqual([...TEMPLATE_CODES].sort());
    expect(TEMPLATES.filter((t) => t.status === 'ready').map((t) => t.code)).toEqual(['professional_academy']);
    const e = effectiveTemplate('driving_school', { terms: { sq: { students: 'Kursantët' } }, guardianship: 'none' });
    expect(e.terms.sq.students).toBe('Kursantët');
    expect(e.terms.en.students).toBe('Candidates');
    expect(e.guardianship).toBe('none');
    expect(effectiveTemplate('unknown', null).code).toBe('professional_academy');
  });
  it('guardian rule: required for all, under 18 only, or never', () => {
    expect(guardianExpected('minors', '2009-01-09', '2027-01-08')).toBe(true);
    expect(guardianExpected('minors', '2009-01-08', '2027-01-08')).toBe(false);
    expect(guardianExpected('required', '1990-01-01', '2027-01-08')).toBe(true);
    expect(guardianExpected('none', '2020-01-01', '2027-01-08')).toBe(false);
  });
});
