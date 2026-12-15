import { describe, expect, it } from 'vitest';
import { errorText } from '../src/error-messages';

describe('DEF-11 localized API errors', () => {
  it('translates known codes in SQ/EN/DE and keeps the stable code', () => {
    expect(errorText('sq', 'forbidden', 403, 'You do not have permission for this action')).toBe('Nuk keni leje për këtë veprim. (forbidden)');
    expect(errorText('de', 'group_full', 409)).toBe('Die Gruppe ist voll. (group_full)');
    expect(errorText('en', 'invalid_credentials', 401)).toBe('Email or password is incorrect. (invalid_credentials)');
  });
  it('never shows the English server text in SQ or DE for unknown codes', () => {
    expect(errorText('sq', 'some_new_rule', 409, 'English detail')).toBe('Veprimi bie ndesh me gjendjen aktuale të të dhënave. (some_new_rule)');
    expect(errorText('de', 'some_new_rule', 400, 'English detail')).not.toContain('English');
    expect(errorText('en', 'some_new_rule', 409, 'English detail')).toBe('English detail (some_new_rule)');
  });
});

describe('DEF-11 coverage', () => {
  it('has Albanian and German text for every error code the API raises', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { ERROR_CODES_TRANSLATED } = await import('../src/error-messages');
    const root = join(__dirname, '../../../apps/api/src');
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
    walk(root);
    const codes = new Set<string>();
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/(?:badRequest|conflict|forbidden|notFound)\(\s*'([a-z_]+)'/g)) codes.add(m[1]!);
      for (const m of s.matchAll(/ApiError\(\s*\d+\s*,\s*'([a-z_]+)'/g)) codes.add(m[1]!);
    }
    expect(codes.size).toBeGreaterThan(200);
    const known = new Set(ERROR_CODES_TRANSLATED);
    expect([...codes].filter((c) => !known.has(c))).toEqual([]);
    expect(errorText('sq', 'unknown_placeholders', 400, 'Unknown placeholders: {x}')).toContain('fusha të panjohura');
  });
});
