/**
 * DEF-05: private files survive a restart, S3 requests are signed correctly, a temporary folder is refused for
 * real records, and a scheduled report runs exactly once even with two workers at the same time.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { FakeClock } from '../src/clock';
import { Database } from '../src/db';
import { SandboxProvider } from '../src/messaging';
import { DEMO_PASSWORD, seed } from '../src/seed';
import { LocalStorage, S3Storage, signV4, storageFromEnv } from '../src/storage';
import { lockedWorkerTick, workerTick } from '../src/worker';
import { TEST_ADMIN_URL, TEST_APP_URL } from './global-setup';
import { setup, type Ctx } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('DEF-05 storage', () => {
  it('matches the published AWS Signature V4 example (GET object with a range)', () => {
    // docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "Example: GET Object".
    const auth = signV4({
      method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt',
      headers: { range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', amzDate: '20130524T000000Z',
    });
    expect(auth).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });

  it('S3 driver writes and reads private objects through signed requests', async () => {
    const objects = new Map<string, Buffer>();
    const seen: { method: string; url: string; auth: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      seen.push({ method: init.method!, url, auth: h.authorization! });
      if (init.method === 'PUT') { objects.set(url, Buffer.from(init.body as Uint8Array)); return new Response(null, { status: 200 }); }
      const v = objects.get(url);
      return v ? new Response(new Uint8Array(v), { status: 200 }) : new Response('no', { status: 404 });
    }) as unknown as typeof fetch;
    const s3 = new S3Storage({ endpoint: 'https://objects.example.eu', bucket: 'school-files', region: 'eu-central-1', accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', prefix: 'pilot/' }, fake);
    const key = '11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222';
    await s3.put(key, PNG);
    expect((await s3.get(key)).equals(PNG)).toBe(true);
    expect(seen[0]!.url).toBe(`https://objects.example.eu/school-files/pilot/${key}`);
    expect(seen.every((r) => r.auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIDTEST/'))).toBe(true);
    await expect(s3.get(key.replace(/2/g, '3'))).rejects.toThrow('HTTP 404');
    await expect(s3.put('../../etc/passwd', PNG)).rejects.toThrow('Invalid storage key');
  });

  it('refuses a temporary folder for real records and names missing S3 settings', () => {
    expect(() => storageFromEnv({ NODE_ENV: 'production', STORAGE_DIR: '/tmp/edu-storage' })).toThrow(/temporary/);
    expect(storageFromEnv({ NODE_ENV: 'production', DEMO_MODE: 'true', STORAGE_DIR: '/tmp/edu-storage' }).description).toMatch(/TEMPORARY/);
    expect(storageFromEnv({ NODE_ENV: 'production', STORAGE_DIR: '/var/data/edu' }).description).toBe('local folder /var/data/edu');
    expect(() => storageFromEnv({ STORAGE_DRIVER: 's3', S3_BUCKET: 'x' })).toThrow(/S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/);
  });

  it('keeps an uploaded document across an API restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'edu-durable-'));
    const ids = await seed(TEST_ADMIN_URL, { truncate: true });
    const clock = new FakeClock(new Date('2027-01-08T08:00:00Z'));
    const start = async () => {
      const database = new Database(TEST_APP_URL);
      const app = await buildApp({ database, clock, messaging: new SandboxProvider(), sandboxWebhookSecret: 'x', storage: new LocalStorage(dir), fileLinkSecret: 'restart-test' });
      const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'admin@scantech.test', password: DEMO_PASSWORD } });
      return { app, database, token: login.json().token as string };
    };
    try {
      const first = await start();
      const up = await first.app.inject({ method: 'POST', url: `/v1/students/${ids.studentElira}/documents`, headers: { authorization: `Bearer ${first.token}` },
        payload: { kind: 'id_document', filename: 'leternjoftimi.png', contentType: 'image/png', dataBase64: PNG.toString('base64') } });
      expect(up.statusCode).toBe(201);
      await first.app.close(); await first.database.close();

      const second = await start(); // a new process: nothing in memory, same storage
      const link = await second.app.inject({ method: 'POST', url: `/v1/documents/${up.json().id}/link`, headers: { authorization: `Bearer ${second.token}` }, payload: {} });
      const file = await second.app.inject({ method: 'GET', url: link.json().url });
      expect(file.statusCode).toBe(200);
      expect(file.rawPayload.equals(PNG)).toBe(true);
      await second.app.close(); await second.database.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('DEF-05 scheduled jobs', () => {
  let ctx: Ctx;
  afterEach(async () => { await ctx.close(); });
  it('sends the morning report once with two workers at the same moment, and a later tick does not repeat it', async () => {
    ctx = await setup('2027-01-08T07:05:00Z'); // after the 08:00 local send time
    const now = ctx.clock.now();
    // Two processes tick at the same moment: one holds the lock, the other skips; jobs are claimed once.
    const [a, b] = await Promise.all([lockedWorkerTick(ctx.database, now), lockedWorkerTick(ctx.database, now)]);
    const ran = [a, b].filter((r) => r !== null);
    expect(ran.length).toBeGreaterThanOrEqual(1);
    expect(ran.reduce((n, r) => n + r!.morningReports, 0)).toBe(4);
    // Without the lock too (e.g. an old process during a deploy): the claim still allows only one run.
    const [c, d] = await Promise.all([workerTick(ctx.database, now), workerTick(ctx.database, now)]);
    expect(c.morningReports + d.morningReports).toBe(0);
    const owner = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await owner.connect();
    try {
      const r = await owner.query(`SELECT (SELECT count(*)::int FROM morning_reports) AS reports, (SELECT count(*)::int FROM outbox WHERE dedupe_key LIKE 'morning_report:%') AS events`);
      expect(r.rows[0]).toEqual({ reports: 4, events: 4 });
    } finally { await owner.end(); }
  });
});
