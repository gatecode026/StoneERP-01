/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Attendance, Block, Complaint, Customer, DailyReport, Dispatch, Employee, Expense, Machine, MachineEntry, Payment, Purchase, Repair, SafetyRecord,
  SalarySheet, Sale, StockItem, StockMovement, Supplier, Task, VehicleTrip, Vehicle, CashEntry, CashClosing, Account,
} from '../models';
import { fieldLevel, scopeFilter, type EffectivePerm } from '../perm/engine';
import type { SessionUser } from '../auth/session';
import type { AppSettings } from '../settings';
import { addDays, addMonths, daysBetween, monthEnd, monthOf, monthStart, todayIST } from '../time';
import { buildDailyReport, workerHome } from './report';
import { computeReminders, computeYield } from './analytics';
import { listPending } from './approvals';
import { getRange } from '../rollup/dailySummary';
import { stockSnapshot } from './stockSnapshot';

type U = Pick<SessionUser, 'id' | 'empCode'>;
const sum = (a: any[], f: (x: any) => number) => a.reduce((t, x) => t + (Number(f(x)) || 0), 0);
const r0 = (n: number) => Math.round(Number(n) || 0);
const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export type HomeKind = 'owner' | 'manager' | 'accountant' | 'supervisor' | 'salesperson' | 'worker' | 'guard' | 'store_keeper' | 'mechanic' | 'cashier' | 'driver' | 'yard_incharge' | 'operator';
const KINDS: HomeKind[] = ['owner', 'manager', 'accountant', 'supervisor', 'salesperson', 'worker', 'guard', 'store_keeper', 'mechanic', 'cashier', 'driver', 'yard_incharge', 'operator'];
export const homeKind = (perm: Pick<EffectivePerm, 'roleKey'>): HomeKind => ((KINDS as string[]).includes(perm.roleKey) ? (perm.roleKey as HomeKind) : 'worker');

/** `denied` lists sections this role's home normally shows but the person has no right to see (the card renders "No permission"). */
function withDenied<T extends Record<string, any>>(perm: EffectivePerm, body: T, needs: Record<string, string>): T & { denied: string[] } {
  return { ...body, denied: Object.entries(needs).filter(([, res]) => !perm.can(res as any, 'view')).map(([section]) => section) };
}
const canCost = (perm: EffectivePerm) => ['read', 'write'].includes(perm.fields.cost);

// ------------------------------------------------------------------ shared pieces
function daySnapshot(d: any) {
  const n = (v: unknown) => Number(v) || 0; // d is one rollup document (read once for the whole home), not five aggregations
  return { sales: n(d?.sales?.total), received: n(d?.receipts?.total), expenses: n(d?.expenses?.total), sqft: n(d?.machines?.sqft), reports: n(d?.reports?.filled) };
}

/** Profit per order (taxable value − cost of goods) and per block (estimated value of saleable stone − total cost). Cost-group data only. */
export async function profitSummary(perm: EffectivePerm, user: U, settings: AppSettings, days = 30) {
  if (!canCost(perm) || !perm.can('profit', 'view')) return null;
  const from = addDays(todayIST(), -days);
  const sf = await scopeFilter(user, perm, 'sales', 'view');
  // the orders, the finished-goods rates and the yield report do not depend on each other: asked together
  const [orders, stock, y]: [any[], Awaited<ReturnType<typeof stockSnapshot>>, Awaited<ReturnType<typeof computeYield>>] = await Promise.all([
    Sale.find({ $and: [{ date: { $gte: from }, stage: { $ne: 'quotation' }, isVoid: false }, sf] }).sort({ date: -1 }).limit(200).select('saleNo date customerName taxable costTotal').lean(),
    stockSnapshot(),
    computeYield(settings),
  ]);
  const orderRows = orders.map((o) => ({ saleNo: o.saleNo, date: o.date, customerName: o.customerName, taxable: o.taxable, cost: o.costTotal || 0, profit: r0(o.taxable - (o.costTotal || 0)), margin: o.taxable ? r2(((o.taxable - (o.costTotal || 0)) / o.taxable) * 100) : 0 }));
  const avgRate = stock.rateCount ? stock.rateSum / stock.rateCount : 0;
  const blockRows = y.rows.filter((b) => b.saleable > 0 && b.stage === 'cut').slice(0, 8).map((b) => ({ blockNo: b.blockNo, saleable: b.saleable, yieldPct: b.yieldPct, totalCost: b.totalCost, costPerSqft: b.costPerSqft, value: r0(b.saleable * avgRate), profit: r0(b.saleable * avgRate - b.totalCost) }));
  return {
    days, orderTotals: { revenue: r0(sum(orderRows, (x) => x.taxable)), cost: r0(sum(orderRows, (x) => x.cost)), profit: r0(sum(orderRows, (x) => x.profit)) },
    orders: orderRows.slice(0, 8), blocks: blockRows, note: 'Block profit uses the average list selling rate of finished goods; order profit uses cost rates at the time the order was written.',
  };
}

async function ageing(user: U, perm: EffectivePerm) {
  const sf = await scopeFilter(user, perm, 'sales', 'view');
  const today = todayIST();
  const [rows, top]: [any[], any[]] = await Promise.all([Sale.aggregate([
    { $match: { $and: [{ stage: { $in: ['order', 'dispatched'] }, isVoid: false, outstanding: { $gt: 0 } }, sf] } },
    { $addFields: { age: { $dateDiff: { startDate: { $dateFromString: { dateString: { $ifNull: ['$invoiceDate', '$date'] } } }, endDate: new Date(`${today}T00:00:00Z`), unit: 'day' } } } },
    { $bucket: { groupBy: '$age', boundaries: [-1000, 16, 31, 61, 100000], default: 'other', output: { amount: { $sum: '$outstanding' }, n: { $sum: 1 } } } },
  ]), Customer.find({ isVoid: false, outstanding: { $gt: 0 } }).sort({ outstanding: -1 }).limit(6).select('name outstanding mobile').lean()]);
  const labels = ['0-15', '16-30', '31-60', '60+'];
  const b = [-1000, 16, 31, 61].map((lo, i) => { const f = rows.find((r) => r._id === lo); return { label: labels[i], amount: f?.amount ?? 0, count: f?.n ?? 0 }; });
  return { buckets: b, total: sum(b, (x) => x.amount), topCustomers: top.map((c) => ({ id: String(c._id), name: c.name, amount: c.outstanding, mobile: c.mobile })) };
}

// ------------------------------------------------------------------ OWNER
/**
 * The graphs of the Owner's home, drawn from the daily rollup (one small document per day): the last 30 days ending on `date`, a day per
 * row, with a zero where nothing happened. A field is included only when the Owner may see all of that data. `money` is the running
 * cash + bank balance at the end of each day, worked back from today's balances through each day's money in and out.
 */
export async function ownerSeries(date: string, perm: EffectivePerm, balanceNow: number | null, prefetched?: any[]) {
  const all = (r: any) => perm.scope(r, 'view') === 'all';
  const from = addDays(date, -29);
  const today = todayIST();
  const rows = prefetched ?? await getRange(from, date > today ? date : today);
  const by = new Map<string, any>(rows.map((r: any) => [r._id, r]));
  const n = (v: unknown) => Number(v) || 0;
  const flow = (d: any) => n(d?.cash?.cashIn) - n(d?.cash?.cashOut) + n(d?.cash?.bankIn) - n(d?.cash?.bankOut);
  const days = Array.from({ length: 30 }, (_, i) => addDays(from, i));
  // balance at the end of `date`: today's balance minus everything that moved after it
  let bal: number | null = null;
  if (balanceNow !== null && daysBetween(date, today) <= 365) {
    bal = balanceNow;
    for (let d = addDays(date, 1); d <= today; d = addDays(d, 1)) bal -= flow(by.get(d));
  }
  const money: Record<string, number> = {};
  if (bal !== null) { let b = bal; for (let i = days.length - 1; i >= 0; i--) { money[days[i]] = r0(b); b -= flow(by.get(days[i])); } }
  return days.map((d) => {
    const x = by.get(d);
    const row: Record<string, any> = { date: d };
    if (all('sales')) { row.sales = r0(n(x?.sales?.total)); row.orders = n(x?.sales?.orders); row.received = r0(n(x?.receipts?.total)); row.dispatches = n(x?.dispatches?.out); }
    if (all('expenses')) row.expenses = r0(n(x?.expenses?.total));
    if (all('machineentries')) { row.sqft = r0(n(x?.machines?.sqft)); row.idleHours = r2(n(x?.machines?.stoppedMins) / 60); }
    if (all('attendance')) { const a = x?.attendance ?? {}; row.present = n(a.present) + n(a.overtime) + n(a.half); row.absent = n(a.absent); row.leave = n(a.leave); }
    if (d in money) row.balance = money[d];
    return row;
  });
}

async function stockLevels(perm: EffectivePerm) {
  if (!perm.can('stockitems', 'view')) return null;
  const rows = (await stockSnapshot()).levels;
  return rows.map((i) => ({ name: i.name, balance: n0(i.balance), minLevel: n0(i.minLevel), unit: i.unit, ratio: n0(i.balance) / i.minLevel })).sort((a, b) => a.ratio - b.ratio).slice(0, 8).map(({ ratio: _r, ...i }) => i);
}
const n0 = (v: unknown) => Number(v) || 0;

/** The suppliers we owe the most. */
async function topCreditors(perm: EffectivePerm) {
  if (!perm.can('purchases', 'view')) return null;
  const rows: any[] = await Supplier.find({ isVoid: false, outstanding: { $gt: 0 } }).sort({ outstanding: -1 }).limit(2).select('name outstanding').lean();
  return rows.map((s) => ({ id: String(s._id), name: s.name, amount: s.outstanding }));
}

async function ownerHome(date: string, user: U, perm: EffectivePerm, settings: AppSettings) {
  // The daily rollup (one small document per day) is read ONCE for everything on this screen: the report (the day + the last week), the
  // today / yesterday cards and the 30-day graphs. It starts at once and every other query runs beside it.
  const rollup = getRange(addDays(date, -29), date > todayIST() ? date : todayIST());
  rollup.catch(() => undefined); // a failure surfaces through Promise.all below; this only stops an unhandled-rejection warning
  const [report, rows, profit, ageingData, stockRows, creditors] = await Promise.all([
    buildDailyReport(date, user, perm, settings, rollup), rollup, profitSummary(perm, user, settings),
    perm.can('sales', 'view') ? ageing(user, perm) : null, stockLevels(perm), topCreditors(perm),
  ]);
  const byDay = (d: string) => daySnapshot(rows.find((r: any) => r._id === d));
  const balanceNow = report.cash ? n0(report.cash.inHand) + n0(report.cash.bank) : null;
  const series = await ownerSeries(date, perm, balanceNow, rows); // no database access: the rows are already here
  return { kind: 'owner', date, report, compare: { today: byDay(date), yesterday: byDay(addDays(date, -1)) }, profit, series, ageing: ageingData, stockLevels: stockRows, creditors, denied: [] as string[] };
}

// ------------------------------------------------------------------ MANAGER
async function managerHome(date: string, user: U, perm: EffectivePerm, settings: AppSettings) {
  const today = todayIST();
  const [report, [machines, entries, overdue, unchecked]] = await Promise.all([buildDailyReport(date, user, perm, settings), Promise.all([
    perm.can('machines', 'view') ? Machine.find({ isVoid: false }).select('name type').lean() : [],
    perm.can('machineentries', 'view') ? MachineEntry.find({ date, isVoid: false }).select('machineId').lean() : [],
    perm.can('tasks', 'view') ? Task.find({ state: 'pending', dueDate: { $lt: today }, isVoid: false }).sort({ dueDate: 1 }).limit(6).select('title assignedName dueDate').lean() : [],
    perm.can('dailyreports', 'view') ? DailyReport.countDocuments({ date, supCheck: '', isVoid: false }) : 0,
  ])]);
  const ran = new Set(entries.map((e: any) => String(e.machineId)));
  const idle = (machines as any[]).filter((m) => !ran.has(String(m._id))).map((m) => ({ id: String(m._id), name: m.name, type: m.type }));
  return withDenied(perm, { kind: 'manager', date, report, board: { machinesWithoutEntry: idle, overdueTasks: overdue, reportsToCheck: unchecked } },
    { attendance: 'attendance', reports: 'dailyreports', machines: 'machineentries', stock: 'stockitems', approvals: 'dashboard' });
}

// ------------------------------------------------------------------ ACCOUNTANT
async function accountantHome(date: string, user: U, perm: EffectivePerm, settings: AppSettings) {
  const today = todayIST();
  const month = monthOf(addDays(`${monthOf(today)}-01`, -1)); // the month being closed
  const [report, [age, payables, invoicesPending, noEway, sheet, closings, unmarked]] = await Promise.all([buildDailyReport(date, user, perm, settings), Promise.all([
    perm.can('sales', 'view') ? ageing(user, perm) : null,
    perm.can('purchases', 'view') ? Purchase.find({ status: 'approved', isVoid: false, outstanding: { $gt: 0 }, dueDate: { $lte: addDays(today, 7) } }).sort({ dueDate: 1 }).limit(8).select('supplierName outstanding dueDate billNo').lean() : [],
    perm.can('sales', 'view') ? Sale.find({ stage: { $in: ['order', 'dispatched'] }, isVoid: false, invoiceNo: { $exists: false } }).sort({ date: 1 }).limit(8).select('saleNo customerName total stage').lean() : [],
    perm.can('dispatches', 'view') ? Dispatch.countDocuments({ direction: 'out', status: 'out', isVoid: false, date: { $gte: addDays(today, -7) }, $or: [{ eway: { $exists: false } }, { eway: '' }] }) : 0,
    perm.can('salarysheets', 'view') ? SalarySheet.findOne({ month, isVoid: false }).select('status totals approvedBy').lean() : null,
    perm.can('cashclosings', 'view') ? CashClosing.find({ date: { $gte: monthStart(month), $lte: monthEnd(month) }, isVoid: false }).select('date flagged').lean() : [],
    perm.can('attendance', 'view') ? Attendance.countDocuments({ date: { $gte: monthStart(month), $lte: monthEnd(month) }, isVoid: false }) : 0,
  ])]);
  const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const checklist = [
    { key: 'closings', ok: closings.length >= days - 4, detail: `${closings.length} of ${days} days closed` },
    { key: 'flagged', ok: !(closings as any[]).some((c) => c.flagged), detail: `${(closings as any[]).filter((c) => c.flagged).length} cash difference(s)` },
    { key: 'salary', ok: ['approved', 'paid'].includes((sheet as any)?.status), detail: (sheet as any)?.status ? `sheet ${(sheet as any).status}` : 'not prepared' },
    { key: 'unbilled', ok: (invoicesPending as any[]).length === 0, detail: `${(invoicesPending as any[]).length} order(s) without a GST bill` },
    { key: 'attendance', ok: unmarked > 0, detail: unmarked ? 'attendance recorded' : 'no attendance for the month' },
  ];
  return withDenied(perm, { kind: 'accountant', date, report, money: { ageing: age, payables, invoicesPending, deliveredWithoutEway: noEway, salary: { month, status: (sheet as any)?.status ?? 'none', net: (sheet as any)?.totals?.net ?? 0 }, checklist, closeMonth: month } },
    { ageing: 'sales', payables: 'purchases', salary: 'salarysheets', cash: 'accounts' });
}

// ------------------------------------------------------------------ SUPERVISOR (team board, no money)
async function supervisorHome(date: string, user: U, perm: EffectivePerm, settings: AppSettings) {
  // every scope filter first (together), then EVERY query of this board together: nothing waits for something it does not need
  const [asf, rsf, msf, esf, tsf] = await Promise.all([
    scopeFilter(user, perm, 'attendance', 'view'),
    perm.can('dailyreports', 'view') ? scopeFilter(user, perm, 'dailyreports', 'view') : null,
    perm.can('machines', 'view') ? scopeFilter(user, perm, 'machines', 'view') : null,
    perm.can('machineentries', 'view') ? scopeFilter(user, perm, 'machineentries', 'view') : null,
    perm.can('tasks', 'view') ? scopeFilter(user, perm, 'tasks', 'view') : null,
  ]);
  const [emps, att, reps, machines, entries, repairs, safety, tasks, taskPendingCount, taskOverdueCount] = await Promise.all([
    Employee.find({ $and: [{ status: 'active', isVoid: false }, asf] }).sort({ name: 1 }).select('empCode name job').lean(),
    Attendance.find({ $and: [{ date, isVoid: false }, asf] }).select('empCode state otHours method').lean(),
    rsf ? DailyReport.find({ $and: [{ date: { $gte: addDays(date, -1), $lte: date }, isVoid: false }, rsf] }).sort({ date: -1 }).select('empCode empName date narration quantity hours problem supCheck photoCount').lean() : [],
    msf ? Machine.find({ $and: [{ isVoid: false }, msf] }).select('name type').lean() : [],
    esf ? MachineEntry.find({ $and: [{ date, isVoid: false }, esf] }).select('machineId machineName outputSqft stoppedMins breakdown').lean() : [],
    perm.can('repairs', 'view') ? Repair.countDocuments({ status: 'open', isVoid: false }) : 0,
    perm.can('safetyrecords', 'view') ? SafetyRecord.find({ kind: 'checkup', isVoid: false, dueDate: { $gt: '', $lte: addDays(date, 15) } }).limit(6).select('empName dueDate').lean() : [],
    tsf ? Task.find({ $and: [{ state: 'pending', isVoid: false }, tsf] }).sort({ dueDate: 1 }).limit(6).select('title details assignedName assignedBy dueDate priority').lean() : [],
    tsf ? Task.countDocuments({ $and: [{ state: 'pending', isVoid: false }, tsf] }) : 0,
    tsf ? Task.countDocuments({ $and: [{ state: 'pending', dueDate: { $lt: date }, isVoid: false }, tsf] }) : 0,
  ]);
  const marks = new Map((att as any[]).map((a) => [a.empCode, a]));
  const team = (emps as any[]).map((e) => ({ empCode: e.empCode, name: e.name, job: e.job, state: marks.get(e.empCode)?.state ?? null, otHours: marks.get(e.empCode)?.otHours ?? null }));
  const reported = new Set((reps as any[]).filter((r) => r.date === date).map((r) => r.empCode));
  const ran = new Set((entries as any[]).map((e) => String(e.machineId)));
  const counts = { present: team.filter((t) => ['present', 'overtime', 'half'].includes(t.state ?? '')).length, absent: team.filter((t) => t.state === 'absent').length, leave: team.filter((t) => t.state === 'leave').length, unmarked: team.filter((t) => !t.state).length };
  return withDenied(perm, {
    kind: 'supervisor', date,
    team: { members: team, counts },
    reports: { toCheck: (reps as any[]).filter((r) => !r.supCheck).slice(0, 12), filled: reported.size, missing: team.filter((t) => !reported.has(t.empCode)).map((t) => t.name).slice(0, 12) },
    machines: { dueEntries: (machines as any[]).filter((m) => !ran.has(String(m._id))).map((m) => ({ id: String(m._id), name: m.name })), outputSqft: sum(entries as any[], (e) => e.outputSqft), breakdowns: (entries as any[]).filter((e) => e.breakdown || e.stoppedMins >= 60).map((e) => ({ name: e.machineName, mins: e.stoppedMins })), openRepairs: repairs },
    safetyDue: safety, tasks, taskCount: taskPendingCount, overdueTaskCount: taskOverdueCount,
  }, { team: 'attendance', reports: 'dailyreports', machines: 'machineentries', tasks: 'tasks', safetyDue: 'safetyrecords' });
}

// ------------------------------------------------------------------ SALESPERSON
async function salespersonHome(date: string, user: U, perm: EffectivePerm) {
  const sf = await scopeFilter(user, perm, 'sales', 'view');
  const month = monthOf(date);
  const [day, mon, open, cust, comps] = await Promise.all([
    Sale.aggregate([{ $match: { $and: [{ date, stage: { $ne: 'quotation' }, isVoid: false }, sf] } }, { $group: { _id: null, t: { $sum: '$total' }, n: { $sum: 1 } } }]),
    Sale.aggregate([{ $match: { $and: [{ date: { $gte: monthStart(month), $lte: date }, stage: { $ne: 'quotation' }, isVoid: false }, sf] } }, { $group: { _id: null, t: { $sum: '$total' }, n: { $sum: 1 } } }]),
    Sale.find({ $and: [{ stage: { $in: ['quotation', 'order'] }, isVoid: false }, sf] }).sort({ date: -1 }).limit(10).select('saleNo date stage customerName total outstanding').lean(),
    perm.can('customers', 'view') ? Customer.find({ $and: [{ isVoid: false, outstanding: { $gt: 0 } }, await scopeFilter(user, perm, 'customers', 'view')] }).sort({ outstanding: -1 }).limit(8).select('name mobile outstanding').lean() : [],
    perm.can('complaints', 'view') ? Complaint.find({ $and: [{ state: { $ne: 'closed' }, isVoid: false }, await scopeFilter(user, perm, 'complaints', 'view')] }).sort({ date: -1 }).limit(6).select('complaintNo customerName problem state date').lean() : [],
  ]);
  // age of each customer's oldest unpaid order
  const ages: Record<string, number> = {};
  if ((cust as any[]).length) {
    const old: any[] = await Sale.aggregate([{ $match: { $and: [{ customerId: { $in: (cust as any[]).map((c) => c._id) }, outstanding: { $gt: 0 }, stage: { $ne: 'quotation' }, isVoid: false }, sf] } }, { $group: { _id: '$customerId', d: { $min: { $ifNull: ['$invoiceDate', '$date'] } } } }]);
    for (const o of old) ages[String(o._id)] = daysBetween(o.d, todayIST());
  }
  return withDenied(perm, {
    kind: 'salesperson', date,
    mine: { today: day[0]?.t ?? 0, todayOrders: day[0]?.n ?? 0, month: mon[0]?.t ?? 0, monthOrders: mon[0]?.n ?? 0 },
    open, customersOwing: (cust as any[]).map((c) => ({ id: String(c._id), name: c.name, mobile: c.mobile, amount: c.outstanding, ageDays: ages[String(c._id)] ?? null })), complaints: comps,
  }, { mine: 'sales', stock: 'stockitems', complaints: 'complaints' });
}

// ------------------------------------------------------------------ job presets: one task first
async function presetHome(kind: HomeKind, date: string, user: U, perm: EffectivePerm) {
  const self = await workerHome(date, user as any);
  const base = { kind, date, self };
  switch (kind) {
    case 'guard': {
      const sf = await scopeFilter(user, perm, 'dispatches', 'view');
      const [loading, outToday, inToday] = await Promise.all([
        Dispatch.find({ $and: [{ direction: 'out', status: 'loading', isVoid: false }, sf] }).sort({ createdAt: 1 }).limit(20).select('gatePassNo truckNo customerName items driverName').lean(),
        Dispatch.countDocuments({ $and: [{ date, direction: 'out', status: 'out', isVoid: false }, sf] }),
        Dispatch.countDocuments({ $and: [{ date, direction: 'in', isVoid: false }, sf] }),
      ]);
      return withDenied(perm, { ...base, gate: { loading, outToday, inToday } }, { gate: 'dispatches' });
    }
    case 'store_keeper': {
      const [low, pending, moves, recentBuys] = await Promise.all([
        perm.can('stockitems', 'view') ? StockItem.find({ belowMin: true, isVoid: false }).sort({ name: 1 }).limit(12).select('name balance minLevel unit').lean() : [],
        perm.can('stockmovements', 'view') ? StockMovement.countDocuments({ status: 'pending', isVoid: false }) : 0,
        perm.can('stockmovements', 'view') ? StockMovement.find({ isVoid: false, date }).sort({ createdAt: -1 }).limit(8).select('itemName type qty ref status').lean() : [],
        perm.can('purchases', 'view') ? Purchase.find({ isVoid: false }).sort({ date: -1 }).limit(5).select('itemName qty supplierName date status').lean() : [],
      ]);
      return withDenied(perm, { ...base, store: { low, pendingDamage: pending, movementsToday: moves, recentPurchases: recentBuys } }, { store: 'stockitems' });
    }
    case 'mechanic': {
      const msf = await scopeFilter(user, perm, 'machines', 'view');
      const rsf = await scopeFilter(user, perm, 'repairs', 'view');
      const [open, machines] = await Promise.all([
        Repair.find({ $and: [{ status: 'open', isVoid: false }, rsf] }).sort({ date: -1 }).limit(15).select('machineName problem date kind').lean(),
        Machine.find({ $and: [{ isVoid: false }, msf] }).select('name type lastServiceDate serviceIntervalDays hourMeter lastServiceHourMeter serviceIntervalHours').lean(),
      ]);
      const today = todayIST();
      const due = (machines as any[]).map((m) => ({ name: m.name, due: m.lastServiceDate && m.serviceIntervalDays ? addDays(m.lastServiceDate, m.serviceIntervalDays) : null })).filter((m) => m.due && m.due <= addDays(today, 7)).sort((a, b) => String(a.due).localeCompare(String(b.due)));
      return withDenied(perm, { ...base, workshop: { open, serviceDue: due, machines: (machines as any[]).length } }, { workshop: 'repairs' });
    }
    case 'cashier': {
      const csf = await scopeFilter(user, perm, 'cashentries', 'view');
      const [accts, closing, flows] = await Promise.all([
        perm.can('accounts', 'view') ? Account.find({ _id: { $in: ['cash', 'bank'] } }).lean() : [],
        perm.can('cashclosings', 'view') ? CashClosing.findOne({ date, isVoid: false }).lean() : null,
        CashEntry.find({ $and: [{ date, isVoid: false }, csf] }).sort({ createdAt: -1 }).limit(10).select('head account type amount').lean(),
      ]);
      const bal = (id: string) => (accts as any[]).find((a) => a._id === id)?.balance ?? 0;
      return withDenied(perm, { ...base, till: { cash: bal('cash'), bank: bal('bank'), closed: Boolean(closing), closing, today: flows } }, { till: 'cashentries' });
    }
    case 'driver': {
      const tsf = await scopeFilter(user, perm, 'vehicletrips', 'view');
      const vsf = await scopeFilter(user, perm, 'vehicles', 'view');
      const [trips, month, vehicles] = await Promise.all([
        VehicleTrip.find({ $and: [{ date, isVoid: false }, tsf] }).select('vehicleName work dieselLitres hours km').lean(),
        VehicleTrip.aggregate([{ $match: { $and: [{ date: { $gte: monthStart(monthOf(date)), $lte: date }, isVoid: false }, tsf] } }, { $group: { _id: null, litres: { $sum: '$dieselLitres' }, n: { $sum: 1 } } }]),
        Vehicle.find({ $and: [{ isVoid: false }, vsf] }).select('name insuranceExpiry fitnessExpiry permitExpiry pucExpiry').lean(),
      ]);
      return withDenied(perm, { ...base, drive: { trips, monthLitres: month[0]?.litres ?? 0, monthTrips: month[0]?.n ?? 0, vehicles } }, { drive: 'vehicletrips' });
    }
    case 'yard_incharge': {
      const bsf = await scopeFilter(user, perm, 'blocks', 'view');
      const dsf = await scopeFilter(user, perm, 'dispatches', 'view');
      const [inYard, inToday] = await Promise.all([
        Block.find({ $and: [{ isVoid: false, stage: 'received' }, bsf] }).sort({ blockNo: -1 }).limit(12).select('blockNo rawanna cft yardLocation date').lean(),
        Dispatch.find({ $and: [{ date, direction: 'in', isVoid: false }, dsf] }).select('truckNo kind driverName').lean(),
      ]);
      return withDenied(perm, { ...base, yard: { inYard, trucksInToday: inToday } }, { yard: 'blocks' });
    }
    case 'operator': {
      const msf = await scopeFilter(user, perm, 'machines', 'view');
      const mesf = await scopeFilter(user, perm, 'machineentries', 'view');
      const [machines, entriesToday] = await Promise.all([
        Machine.find({ $and: [{ isVoid: false }, msf] }).select('name type location hourMeter status').lean(),
        MachineEntry.find({ $and: [{ date, isVoid: false }, mesf] }).select('machineName shift hoursProduced outputSqft').lean(),
      ]);
      return withDenied(perm, { ...base, operator: { machines, entriesToday } }, { operator: 'machines' });
    }
    default:
      return { ...base, denied: [] as string[] };
  }
}

async function withSelf<T extends object>(home: Promise<T>, date: string, user: SessionUser) {
  const [h, self] = await Promise.all([home, workerHome(date, user as any)]);
  return { ...h, self };
}

/** One round trip per role home. The response contains exactly the sections that role is allowed to see. */
export async function buildHome(date: string, user: SessionUser, perm: EffectivePerm, settings: AppSettings) {
  const kind = homeKind(perm);
  switch (kind) {
    case 'owner': return ownerHome(date, user, perm, settings);
    // everybody who is also an employee sees their own attendance (and the Punch button) at the top of their home
    case 'manager': return withSelf(managerHome(date, user, perm, settings), date, user);
    case 'accountant': return withSelf(accountantHome(date, user, perm, settings), date, user);
    case 'supervisor': return withSelf(supervisorHome(date, user, perm, settings), date, user);
    case 'salesperson': return withSelf(salespersonHome(date, user, perm), date, user);
    case 'worker': return { kind, date, self: await workerHome(date, user), denied: [] as string[] };
    default: return presetHome(kind, date, user, perm);
  }
}

void computeReminders; void listPending; void fieldLevel;
