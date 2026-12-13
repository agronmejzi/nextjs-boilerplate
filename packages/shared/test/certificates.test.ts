import { describe, expect, it } from 'vitest';
import { addMonthsIso, formatSerial, isValidSerial, maskName, renderCertificateText } from '../src/certificates';

describe('certificates', () => {
  it('makes serials with a check character that catches typos', () => {
    const s = formatSerial('sca', 2027, 42);
    expect(s).toMatch(/^SCA-2027-000042-[0-9A-Z]$/);
    expect(isValidSerial(s)).toBe(true);
    expect(isValidSerial(s.replace('000042', '000024'))).toBe(false);
    expect(isValidSerial(s.toLowerCase())).toBe(true);
  });
  it('fills placeholders, keeps unknown ones visible, masks names, adds months', () => {
    expect(renderCertificateText('{{student}} përfundoi {{program}} ({{ hours }} orë) {{x}}', { student: 'Dren Berisha', program: 'Python', hours: '48' }))
      .toBe('Dren Berisha përfundoi Python (48 orë) {{x}}');
    expect(maskName('Dren Berisha')).toBe('Dren B.');
    expect(maskName('Ana Maria Krasniqi')).toBe('Ana M. K.');
    expect(addMonthsIso('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsIso('2027-03-15', 24)).toBe('2029-03-15');
  });
});
