import { resetSchema, runMigrations } from '../src/migrations';

export const TEST_ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://edu_owner:edu_owner_dev@localhost:5432/edu_test';
export const TEST_APP_URL = process.env.TEST_DATABASE_URL ?? 'postgres://edu_app:edu_app_dev@localhost:5432/edu_test';

export default async function setup() {
  await resetSchema(TEST_ADMIN_URL);
  await runMigrations(TEST_ADMIN_URL, new URL(TEST_APP_URL).username, () => undefined);
}
