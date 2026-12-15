/**
 * Private object storage behind an adapter. Local filesystem driver for
 * development and the pilot; an S3-compatible driver can implement the same
 * interface. Keys are always prefixed with the tenant ID.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface ObjectStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export class LocalStorage implements ObjectStorage {
  constructor(private readonly root: string) {}
  private resolve(key: string) {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid storage key');
    return path.join(this.root, key);
  }
  async put(key: string, data: Buffer) {
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data, { mode: 0o600 });
  }
  async get(key: string) {
    return readFile(this.resolve(key));
  }
}

/**
 * DEF-05: S3-compatible private object storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO, Scaleway...).
 * Objects are written without any public ACL; the bucket must block public access. Requests are signed
 * with AWS Signature Version 4 using only node:crypto, so no SDK is needed.
 */
export interface S3Config {
  endpoint: string; // e.g. https://s3.eu-central-1.amazonaws.com or https://<account>.r2.cloudflarestorage.com
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Prefix inside the bucket, e.g. "pilot/". */
  prefix?: string;
  /** Path-style URLs (endpoint/bucket/key). True for MinIO, R2 and most non-AWS providers. */
  pathStyle?: boolean;
}

const sha256hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, v: string) => createHmac('sha256', k).update(v).digest();
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature V4 for one request; exported for the published AWS test vector. */
export function signV4(input: {
  method: string; host: string; path: string; query?: string; headers: Record<string, string>; payloadHash: string;
  region: string; service?: string; accessKeyId: string; secretAccessKey: string; amzDate: string;
}): string {
  const service = input.service ?? 's3';
  const date = input.amzDate.slice(0, 8);
  const hdrs = Object.entries({ ...input.headers, host: input.host })
    .map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signedHeaders = hdrs.map(([k]) => k).join(';');
  const canonical = [input.method, input.path, input.query ?? '', hdrs.map(([k, v]) => `${k}:${v}\n`).join(''), signedHeaders, input.payloadHash].join('\n');
  const scope = `${date}/${input.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', input.amzDate, scope, sha256hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`;
}

export class S3Storage implements ObjectStorage {
  constructor(private readonly c: S3Config, private readonly fetchImpl: typeof fetch = fetch) {}
  private target(key: string) {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid storage key');
    const base = new URL(this.c.endpoint);
    const objectPath = `${this.c.prefix ?? ''}${key}`.split('/').map(rfc3986).join('/');
    const pathStyle = this.c.pathStyle ?? true;
    const host = pathStyle ? base.host : `${this.c.bucket}.${base.host}`;
    const basePath = base.pathname.replace(/\/$/, '');
    const p = pathStyle ? `${basePath}/${rfc3986(this.c.bucket)}/${objectPath}` : `${basePath}/${objectPath}`;
    return { url: `${base.protocol}//${host}${p}`, host, path: p };
  }
  private async send(method: 'PUT' | 'GET', key: string, body?: Buffer) {
    const t = this.target(key);
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const payloadHash = sha256hex(body ?? '');
    const headers: Record<string, string> = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
    if (body) headers['content-type'] = 'application/octet-stream';
    const authorization = signV4({ method, host: t.host, path: t.path, headers, payloadHash, region: this.c.region, accessKeyId: this.c.accessKeyId, secretAccessKey: this.c.secretAccessKey, amzDate });
    const res = await this.fetchImpl(t.url, { method, headers: { ...headers, authorization }, body: body ? new Uint8Array(body) : undefined });
    if (!res.ok) throw new Error(`Object storage ${method} failed with HTTP ${res.status}`);
    return res;
  }
  async put(key: string, data: Buffer) { await this.send('PUT', key, data); }
  async get(key: string) { return Buffer.from(await (await this.send('GET', key)).arrayBuffer()); }
}

/**
 * Chooses the storage driver from the environment. STORAGE_DRIVER=s3 needs S3_ENDPOINT, S3_BUCKET, S3_REGION,
 * S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY. A pilot with real records (production without DEMO_MODE) refuses a
 * temporary local folder, because files there are lost on restart (DEF-05).
 */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): { storage: ObjectStorage; description: string } {
  if (env.STORAGE_DRIVER === 's3') {
    const need = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].filter((k) => !env[k]);
    if (need.length) throw new Error(`STORAGE_DRIVER=s3 needs ${need.join(', ')}`);
    return {
      storage: new S3Storage({ endpoint: env.S3_ENDPOINT!, bucket: env.S3_BUCKET!, region: env.S3_REGION!, accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY!, prefix: env.S3_PREFIX, pathStyle: env.S3_PATH_STYLE !== 'false' }),
      description: `s3 bucket ${env.S3_BUCKET}`,
    };
  }
  const dir = env.STORAGE_DIR ?? '.local-storage';
  const production = env.NODE_ENV === 'production';
  const demo = env.DEMO_MODE === 'true';
  const temporary = /^\/(tmp|var\/tmp)(\/|$)/.test(path.resolve(dir));
  if (production && !demo && temporary) throw new Error(`STORAGE_DIR ${dir} is temporary; use STORAGE_DRIVER=s3 or a persistent disk for real records`);
  return { storage: new LocalStorage(dir), description: `local folder ${dir}${temporary ? ' (TEMPORARY: files are lost on restart)' : ''}` };
}

/** In-memory driver for tests. */
export class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, Buffer>();
  async put(key: string, data: Buffer) { this.objects.set(key, data); }
  async get(key: string) {
    const v = this.objects.get(key);
    if (!v) throw new Error('Not found');
    return v;
  }
}

export const ALLOWED_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Short-lived signed link: org, document and expiry, HMAC-SHA256. */
export function signFileLink(secret: string, orgId: string, docId: string, expiresAt: Date): string {
  const body = Buffer.from(JSON.stringify({ o: orgId, d: docId, e: Math.floor(expiresAt.getTime() / 1000) })).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyFileLink(secret: string, token: string, now: Date): { orgId: string; docId: string } | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const v = JSON.parse(Buffer.from(body, 'base64url').toString()) as { o: string; d: string; e: number };
  if (v.e * 1000 < now.getTime()) return null;
  return { orgId: v.o, docId: v.d };
}
