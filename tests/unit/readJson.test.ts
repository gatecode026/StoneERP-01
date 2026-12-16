import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readJson } from '@/lib/client';

// Hostinger puts its own gzip step in front of the app: the browser can be handed gzip bytes (once or twice) that the
// Content-Encoding header does not account for. readJson must still produce the object.
const payload = { data: [{ _id: '1', empCode: 'EMP-0001' }], total: 1 };
const json = Buffer.from(JSON.stringify(payload));
const res = (body: Buffer | string) => new Response(new Uint8Array(typeof body === 'string' ? Buffer.from(body) : body));

describe('readJson', () => {
  it('parses plain JSON', async () => { expect(await readJson(res(json))).toEqual(payload); });
  it('unpacks gzip bytes that the headers did not declare', async () => { expect(await readJson(res(gzipSync(json)))).toEqual(payload); });
  it('unpacks gzip applied twice', async () => { expect(await readJson(res(gzipSync(gzipSync(json))))).toEqual(payload); });
  it('still rejects an empty or non-JSON body so api() can fall back to null', async () => {
    await expect(readJson(res(''))).rejects.toBeTruthy();
    await expect(readJson(res('<html>'))).rejects.toBeTruthy();
  });
});
