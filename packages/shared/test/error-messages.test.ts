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
