/** Staging check: /version tells which release, commit and newest migration the API runs, and nothing else. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { setup, type Ctx } from './helpers';
import { API_RELEASE } from '../src/app';

let ctx: Ctx;
const saved = { ...process.env };
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { process.env = { ...saved }; await ctx.close(); });

describe('/version', () => {
  it('reports the release, the deployed commit and the newest applied migration without signing in', async () => {
    process.env.RENDER_GIT_COMMIT = 'abc1234def';
    process.env.RENDER_GIT_BRANCH = 'claude/project-thread-kajs1n';
    process.env.APP_ENVIRONMENT = 'staging';
    const res = await ctx.app.inject({ method: 'GET', url: '/version' });
    expect(res.statusCode).toBe(200);
    const newest = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort().at(-1);
    expect(res.json()).toEqual({ release: API_RELEASE, revision: 'abc1234def', branch: 'claude/project-thread-kajs1n', environment: 'staging', latestMigration: newest });
    expect(API_RELEASE).toBe('v2.1');
  });

  it('says "local" when no platform commit is known', async () => {
    delete process.env.RENDER_GIT_COMMIT; delete process.env.GIT_COMMIT;
    expect((await ctx.app.inject({ method: 'GET', url: '/version' })).json().revision).toBe('local');
  });
});
