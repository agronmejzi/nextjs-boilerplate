/**
 * Private object storage behind an adapter. Local filesystem driver for
 * development and the pilot; an S3-compatible driver can implement the same
 * interface. Keys are always prefixed with the tenant ID.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';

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
