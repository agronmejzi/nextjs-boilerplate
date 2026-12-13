export interface Config {
  databaseUrl: string;
  databaseAdminUrl: string;
  port: number;
  sandboxWebhookSecret: string;
  appDbRole: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  const databaseAdminUrl = env.DATABASE_ADMIN_URL;
  if (!databaseUrl || !databaseAdminUrl) {
    throw new Error('DATABASE_URL and DATABASE_ADMIN_URL must be set. Copy .env.example to .env.');
  }
  return {
    databaseUrl,
    databaseAdminUrl,
    port: Number(env.API_PORT ?? 4000),
    sandboxWebhookSecret: env.SANDBOX_WEBHOOK_SECRET ?? 'change-me-sandbox-secret',
    appDbRole: new URL(databaseUrl).username,
  };
}
