export const LOCALES = ['sq', 'en', 'de'] as const;
export type Locale = (typeof LOCALES)[number];
