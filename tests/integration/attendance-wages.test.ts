/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers';
import { api, call, makeUser, resetCaches, type Who } from '../api';
import { Attendance } from '@/lib/models';
import { todayIST } from '@/lib/time';
import * as wages from '@/app/api/attendance/wages/route';

let db: Awaited<ReturnType<typeof useTestDb>>;
const who: Record<string, Who> = {};
const today = todayIST();
const month = today.slice(0, 7);
const get = async (w: Who) => call(w, wages.GET as never, `/api/attendance/wages?month=${month}&codes=E001,E002`);

beforeAll(async () => {
  db = await useTestDb('attwages');
  resetCaches();
  who.owner = await makeUser('owner');
  who.supervisor = await makeUser('supervisor', { empCode: 'E900' });
  for (const [empCode, name, sup] of [['E001', 'Ramesh', 'E900'], ['E002', 'Sunil', undefined]] as const) {
    await api.create(who.owner, 'employees', { empCode, name, job: 'Helper', supervisorCode: sup, payType: 'daily', rate: 600, joiningDate: `${month}-01` });
  }
  await Attendance.create({ empCode: 'E001', date: today, state: 'present' });
}, 60_000);
afterAll(async () => { await db.close(); });

describe('attendance screen: days, wages and advance', () => {
  it('takes the advance off the wages of the days worked', async () => {
    let r = await get(who.owner);
    expect(r.status).toBe(200);
    expect(r.json.rows.E001).toMatchObject({ daysPresent: 1, wages: 600, advanceCut: 0, net: 600 });
    expect((await api.create(who.owner, 'advances', { empCode: 'E001', amount: 500 })).status).toBeLessThan(300);
    r = await get(who.owner);
    expect(r.json.rows.E001).toMatchObject({ wages: 600, advanceCut: 500, net: 100, outstanding: 500 });
  });

  it('gives a supervisor only the days of their own team, never money', async () => {
    const r = await get(who.supervisor);
    expect(r.status).toBe(200);
    expect(r.json.money).toBe(false);
    expect(r.json.rows.E001).toEqual({ daysPresent: 1, present: 1, half: 0 });
    expect(r.json.rows.E002).toBeUndefined();
  });
});
