'use client';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import toast from '@/lib/toast';
import { useApp, useFetch } from '@/components/Providers';
import { Sheet, KV, Badge, Field, SkeletonList } from '@/components/ui';
import { confirmDialog } from '@/components/Dialogs';
import { api, submit } from '@/lib/client';
import { inr, fmtDate, todayISO } from '@/lib/format';
import { trNow } from '@/lib/trNow';
import T from '@/components/T';

const monthName = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * One person's month from the attendance screen: days worked, wages, the advance taken off and what is left to pay,
 * with the form to give a new advance (e.g. ₹500) and the list of advances.
 */
export default function WagesSheet({ person, month, info, money, onClose, onChanged }) {
  const { can } = useApp();
  const code = person?.empCode;
  const list = useFetch(code && can('advances', 'view') ? `/api/advances?empCode=${encodeURIComponent(code)}&sort=-date&limit=20` : null);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function give(e) {
    e.preventDefault();
    if (busy) return;
    if (!(Number(amount) > 0)) { setError('Enter an amount above zero'); return; }
    setBusy(true); setError('');
    try {
      const r = await submit('/api/advances', { empCode: code, amount: Number(amount), date, ...(reason.trim() ? { reason: reason.trim() } : {}) }, { label: trNow('Advance for {n}', { n: person.name }) });
      toast.success(r?.status === 'pending' ? 'Advance saved. It is waiting for approval.' : 'Advance saved');
      setAmount(''); setReason('');
      list.reload(); onChanged();
    } catch (err) { setError(err.message); }
    setBusy(false);
  }
  async function remove(a) {
    if (!await confirmDialog(trNow('Cancel this advance of {n}?', { n: inr(a.amount) }))) return;
    try {
      await api(`/api/advances/${a._id}`, { method: 'DELETE', body: {} });
      toast.success('Advance cancelled');
      list.reload(); onChanged();
    } catch (err) { toast.error(err.message); }
  }

  const carried = info && money ? Math.max(0, (info.outstanding || 0) - (info.paid ? 0 : info.advanceCut || 0)) : 0;
  return (
    <Sheet open={!!person} onClose={onClose} title={person ? `${person.name} · ${person.empCode}` : ''}>
      {person && (
        <div className="space-y-4">
          <div>
            <div className="text-xs font-semibold text-char-500 mb-1">{monthName(month)}</div>
            {!info ? <SkeletonList n={3} className="h-6" /> : (<>
              <KV label="Days worked">{info.daysPresent}</KV>
              {money && (<>
                <KV label="Wages earned">{inr(info.wages)}</KV>
                {info.formula && <div className="text-[11px] text-char-500 py-1">{info.formula}</div>}
                {info.pfEsi > 0 && <KV label="PF / ESI">− {inr(info.pfEsi)}</KV>}
                <KV label="Advance taken off">− {inr(info.advanceCut)}</KV>
                <div className="flex justify-between gap-3 py-2 text-base font-bold"><span><T>To pay</T></span><span>{inr(info.net)}{info.paid && <> <Badge tone="green"><T>Paid</T></Badge></>}</span></div>
                {carried > 0 && <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-2 py-1.5"><T vars={{ n: inr(carried) }}>{'Advance still to be taken from later wages: {n}'}</T></div>}
              </>)}
            </>)}
          </div>

          {can('advances', 'create') && (
            <form onSubmit={give} noValidate className="border-t border-sand-200 pt-3">
              <h3 className="font-bold text-sm mb-2"><T>Give advance</T></h3>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Amount (₹)" htmlFor="adv-amount" required error={error}>
                  <input id="adv-amount" type="number" inputMode="decimal" min="1" step="any" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </Field>
                <Field label="Date" htmlFor="adv-date">
                  <input id="adv-date" type="date" className="input" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value || todayISO())} />
                </Field>
                <Field label="Reason" htmlFor="adv-reason" className="col-span-2">
                  <input id="adv-reason" className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
              </div>
              <button type="submit" className="btn-primary btn-sm mt-2" disabled={busy}><T>{busy ? 'Saving…' : 'Give advance'}</T></button>
            </form>
          )}

          {can('advances', 'view') && (
            <div className="border-t border-sand-200 pt-3">
              <h3 className="font-bold text-sm mb-1"><T>Advances</T></h3>
              {list.loading ? <SkeletonList n={2} className="h-8" /> : list.error ? <div role="alert" className="text-sm text-red-600">{list.error.message}</div> : !(list.data || []).length ? (
                <div className="text-sm text-char-500"><T>No advance given yet</T></div>
              ) : list.data.map((a) => (
                <div key={a._id} className="flex items-center justify-between gap-2 py-1.5 border-b border-sand-100 text-sm">
                  <div className="min-w-0">
                    <b>{inr(a.amount)}</b> <span className="text-char-500">· {fmtDate(a.date)}{a.reason ? ` · ${a.reason}` : ''}</span>
                    {a.status !== 'approved' && <> <Badge tone={a.status === 'pending' ? 'amber' : 'gray'}><T>{a.status === 'pending' ? 'Waiting for approval' : 'Rejected'}</T></Badge></>}
                    {a.recovered > 0 && <div className="text-[11px] text-char-500"><T vars={{ n: inr(a.recovered) }}>{'{n} already taken from salary'}</T></div>}
                  </div>
                  {can('advances', 'void') && !(a.recovered > 0) && (
                    <button type="button" className="icon-btn text-red-600 shrink-0" onClick={() => remove(a)} aria-label="Cancel advance" title="Cancel advance"><Trash2 size={14} /></button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
