/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers';
import { api, makeUser, resetCaches, type Who } from '../api';

let db: Awaited<ReturnType<typeof useTestDb>>;
let owner: Who;

beforeAll(async () => {
  db = await useTestDb('stocksizetext'); resetCaches();
  owner = await makeUser('owner');
});
afterAll(async () => { await db.close(); });

describe('stock item sizes take words as well as numbers', () => {
  it('keeps words as written, stores a typed number as a number, and a blank stays blank', async () => {
    const r = await api.create(owner, 'stockitems', { name: 'Kotah Blue', sizeL: 'Random', sizeW: '600', thickness: '25' });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json).toMatchObject({ sizeL: 'Random', sizeW: 600, size: 'Random×600' });

    const p = await api.patch(owner, 'stockitems', r.json._id, { sizeL: '600-900', sizeW: '' });
    expect(p.status, JSON.stringify(p.json)).toBe(200);
    expect(p.json.sizeL).toBe('600-900');
    expect(p.json.sizeW).toBe(''); // not turned into 0
  });

  it('a word in a size can be searched; a number still matches a numeric size', async () => {
    await api.create(owner, 'stockitems', { name: 'Dholpur Pink', sizeL: 'Free length', sizeW: 450 });
    expect((await api.list(owner, 'stockitems', 'q=free')).json.data.map((x: any) => x.name)).toEqual(['Dholpur Pink']);
    expect((await api.list(owner, 'stockitems', 'q=450')).json.data.map((x: any) => x.name)).toContain('Dholpur Pink');
  });

  it('refuses a size that is too long', async () => {
    expect((await api.create(owner, 'stockitems', { name: 'Too Long', sizeL: 'x'.repeat(41) })).status).toBe(400);
  });
});
