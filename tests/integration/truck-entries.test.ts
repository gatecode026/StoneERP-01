/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers';
import { api, makeUser, resetCaches, type Who } from '../api';
import { todayIST } from '@/lib/time';

let db: Awaited<ReturnType<typeof useTestDb>>;
const who: Record<string, Who> = {};

beforeAll(async () => {
  db = await useTestDb('truckentries');
  resetCaches();
  who.owner = await makeUser('owner');
  who.worker = await makeUser('worker', { empCode: 'E001' });
}, 60_000);
afterAll(async () => { await db.close(); });

describe('truck entries', () => {
  it('can be added, changed and deleted', async () => {
    const r = await api.create(who.owner, 'truckentries', { date: todayIST(), truckNo: 'rj06 ga 1234', driverName: 'Ramesh', driverMobile: '9811122222', transporter: 'Shyam Transport', km: 420, tons: 30, perTonCost: 850, totalAmount: 25500, address: 'Kota Road, Bijoliya' });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ truckNo: expect.stringContaining('1234'), totalAmount: 25500, km: 420, tons: 30 });
    expect((await api.patch(who.owner, 'truckentries', r.json._id, { totalAmount: 26000 })).json.totalAmount).toBe(26000);
    expect((await api.void(who.owner, 'truckentries', r.json._id)).status).toBe(200);
    expect((await api.list(who.owner, 'truckentries')).json.data).toHaveLength(0);
  });

  it('refuses a missing truck number, a negative amount and a person without the right', async () => {
    expect((await api.create(who.owner, 'truckentries', { date: todayIST() })).status).toBe(400);
    expect((await api.create(who.owner, 'truckentries', { date: todayIST(), truckNo: 'RJ06 GA 1234', totalAmount: -1 })).status).toBe(400);
    expect((await api.create(who.worker, 'truckentries', { date: todayIST(), truckNo: 'RJ06 GA 1234' })).status).toBe(403);
  });
});
