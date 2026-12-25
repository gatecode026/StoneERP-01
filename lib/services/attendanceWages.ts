/* eslint-disable @typescript-eslint/no-explicit-any */
import { Advance, Employee } from '../models';
import type { AuthCtx } from '../api/withAuth';
import { getSettings } from '../settings';
import { computeSalary, getSheet } from './salary';
import { viewableFilter } from './attendanceSheet';
import { round2 } from './core';

/**
 * One month's days worked per person, and what they have earned after advances. The figures are the salary sheet's own
 * (computeSalary; an approved sheet stays frozen), so the attendance screen and the salary screen never disagree.
 * Money is only sent to people who may see salary sheets; everyone else gets the days.
 */
export async function monthWages(auth: AuthCtx, month: string, empCodes: string[]) {
  const mayView = await viewableFilter(auth);
  const codes: string[] = empCodes.length
    ? ((await Employee.find({ $and: [{ empCode: { $in: empCodes } }, mayView] }, 'empCode').lean()) as any[]).map((e) => e.empCode)
    : [];
  const money = auth.perm.can('salarysheets', 'view');
  if (!codes.length) return { month, money, frozen: false, rows: {} };

  const settings = await getSettings();
  const live = await computeSalary(month, settings, { empCodes: codes });
  const days = Object.fromEntries(live.map((r) => [r.empCode, { daysPresent: r.daysPresent, present: r.present, half: r.half }]));
  if (!money) return { month, money, frozen: false, rows: days };

  const [sheet, advances] = await Promise.all([
    getSheet(month, settings, codes),
    Advance.find({ empCode: { $in: codes }, isVoid: false, status: { $in: ['approved', 'pending'] } }).select('empCode amount recovered status').lean() as unknown as Promise<any[]>,
  ]);
  const frozen = sheet.status === 'approved' || sheet.status === 'paid';
  const data: Record<string, any> = days;
  for (const r of sheet.rows) {
    if (!data[r.empCode]) continue;
    const mine = advances.filter((a) => a.empCode === r.empCode);
    Object.assign(data[r.empCode], {
      wages: r.wages, pfEsi: r.pf + r.esi, advanceCut: r.advanceRecovery, net: r.net, formula: r.formula, paid: Boolean(r.paid),
      outstanding: round2(mine.filter((a) => a.status === 'approved').reduce((t, a) => t + a.amount - (a.recovered ?? 0), 0)),
      pending: round2(mine.filter((a) => a.status === 'pending').reduce((t, a) => t + a.amount, 0)),
    });
  }
  return { month, money, frozen, rows: data };
}
