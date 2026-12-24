/* eslint-disable @typescript-eslint/no-explicit-any */
import { Due } from '../models';
import type { EffectivePerm } from '../perm/engine';

export type DueSide = { total: number; top: { id: string; name: string; amount: number }[] };

/**
 * One side of who owes whom, from the Debtors / Creditors section only: sales and purchase balances are deliberately not mixed in.
 * null when the person may not see the section.
 */
async function side(perm: EffectivePerm, key: 'debtor' | 'creditor'): Promise<DueSide | null> {
  if (!perm.can('dues', 'view')) return null;
  const match = { isVoid: false, side: key };
  const [top, sum]: [any[], any[]] = await Promise.all([
    Due.find(match).sort({ amount: -1 }).limit(2).select('name amount').lean(),
    Due.aggregate([{ $match: match }, { $group: { _id: null, v: { $sum: '$amount' } } }]),
  ]);
  return { total: Math.round((sum[0]?.v ?? 0) * 100) / 100, top: top.map((d) => ({ id: String(d._id), name: d.name, amount: d.amount })) };
}

export async function duesSummary(perm: EffectivePerm) {
  const [debtors, creditors] = await Promise.all([side(perm, 'debtor'), side(perm, 'creditor')]);
  return { debtors, creditors };
}
