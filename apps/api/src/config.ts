export interface Config {
  databaseUrl: string;
  databaseAdminUrl: string;
  port: number;
  sandboxWebhookSecret: string;
  appDbRole: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseAdminUrl = env.DATABASE_ADMIN_URL;
  // Hosted setup (docs/DEPLOY.md): only the owner URL is given; the application role edu_app is derived from it
  // and created by `db:deploy` with APP_DB_PASSWORD.
  const databaseUrl = env.DATABASE_URL || (databaseAdminUrl && env.APP_DB_PASSWORD ? appUrlFrom(databaseAdminUrl, env.APP_DB_PASSWORD, env.APP_DB_ROLE || 'edu_app') : undefined);
  if (!databaseUrl || !databaseAdminUrl) {
    // Name what is missing (never the values) so a hosted deploy log says what to fix.
    const missing = [!databaseAdminUrl && 'DATABASE_ADMIN_URL', !databaseUrl && !env.APP_DB_PASSWORD && 'DATABASE_URL (or APP_DB_PASSWORD)'].filter(Boolean).join(', ');
    throw new Error(`Missing database settings: ${missing}. Locally copy .env.example to .env; hosted, see docs/DEPLOY.md.`);
  }
  return {
    databaseUrl,
    databaseAdminUrl,
    port: Number(env.API_PORT ?? 4000),
    sandboxWebhookSecret: env.SANDBOX_WEBHOOK_SECRET ?? 'change-me-sandbox-secret',
    appDbRole: new URL(databaseUrl).username,
  };
}

/** The owner's connection string with the application role's user name and password. */
export function appUrlFrom(adminUrl: string, password: string, role = 'edu_app'): string {
  const u = new URL(adminUrl);
  u.username = role;
  u.password = password;
  return u.toString();
}

/**
 * Dedicated synthetic demo (DEF-04, DEF-17): DEMO_MODE=true, or any NODE_ENV other than production (local development
 * and tests). Outside it, ".test" demo accounts cannot sign in and privileged roles must use two-factor sign-in.
 */
export const demoModeFromEnv = (env: NodeJS.ProcessEnv = process.env) => env.DEMO_MODE === 'true' || env.NODE_ENV !== 'production';
