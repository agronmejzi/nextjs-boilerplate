import { describe, expect, it } from 'vitest';
import { DICTIONARIES, LOCALES, translate } from '../src/i18n';

// DEF-10: every locale has every key, with the same {placeholders}, and German is not silently English.
describe('i18n coverage', () => {
  const dicts = DICTIONARIES as unknown as Record<string, Record<string, string>>;
  it('exposes the dictionaries for checking', () => { expect(dicts).toBeTruthy(); });
  it('has every key in sq, en and de with matching placeholders', () => {
    const en = dicts!.en!;
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
    for (const loc of LOCALES) {
      const d = dicts![loc]!;
      const missing = Object.keys(en).filter((k) => !(k in d));
      expect(missing, `${loc} missing`).toEqual([]);
      const mismatched = Object.keys(en).filter((k) => ph(d[k]!) !== ph(en[k]!));
      expect(mismatched, `${loc} placeholders`).toEqual([]);
    }
  });
  it('German differs from English for most texts (not a copy)', () => {
    const en = dicts!.en!, de = dicts!.de!;
    const same = Object.keys(en).filter((k) => en[k] === de[k] && /[a-z]{4}/.test(en[k]!));
    expect(same.length / Object.keys(en).length).toBeLessThan(0.05);
    expect(translate('de', 'common.save' as never)).toBe('Speichern');
  });
});
