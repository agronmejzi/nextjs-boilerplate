import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Local machines only: keeps the generated synthetic owner TOTP secret in a git-ignored file at the repository root so
 * browser checks (scripts/e2e-billing.mjs) can sign in as the demo platform owner. The value is never printed.
 */
export function writeLocalDemoSecrets(ownerTotpSecret: string): string {
  const file = resolve(process.env.DEMO_SECRETS_FILE ?? new URL('../../../../.local-demo-secrets.json', import.meta.url).pathname);
  writeFileSync(file, JSON.stringify({ ownerTotpSecret, note: 'Synthetic local demo only. Git-ignored. Never use in a pilot.' }, null, 2), { mode: 0o600 });
  return file;
}
