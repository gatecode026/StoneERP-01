'use client';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import CrudPage from '@/components/CrudPage';
import { RoleGuard, StatCard, Tabs } from '@/components/ui';
import { useApp, useFetch } from '@/components/Providers';
import { inr, fmtDate } from '@/lib/format';

const SIDES = {
  debtors: {
    side: 'debtor', subtitle: 'People who owe us money', label: 'Debtor', addLabel: 'Add debtor', emptyText: 'No debtors added yet',
  },
  creditors: {
    side: 'creditor', subtitle: 'People we owe money to', label: 'Creditor', addLabel: 'Add creditor', emptyText: 'No creditors added yet',
  },
};

const fields = [
  { name: 'name', label: 'Name', required: true, rule: 'partyName', wide: true },
  { name: 'amount', label: 'Amount (₹)', type: 'number', required: true, validate: (f) => (f.amount !== '' && f.amount != null && !(Number(f.amount) > 0) ? 'Enter an amount above zero' : '') },
  { name: 'date', label: 'Date', type: 'date', required: true },
];

const columns = [
  { key: 'name', label: 'Name', primary: true },
  { key: 'amount', label: 'Amount', align: 'right', render: (r) => <b>{inr(r.amount)}</b> },
  { key: 'date', label: 'Date', render: (r) => fmtDate(r.date) },
];

function Dues() {
  const { t } = useApp();
  const sp = useSearchParams();
  const [tab, setTab] = useState(sp.get('tab') === 'creditors' ? 'creditors' : 'debtors');
  const cfg = SIDES[tab];
  const overview = useFetch('/api/dues/overview');
  const { reload } = overview;
  // the list announces a delete with this event; adding and editing call onSaved
  useEffect(() => {
    window.addEventListener('vss-data-changed', reload);
    return () => window.removeEventListener('vss-data-changed', reload);
  }, [reload]);
  const debtors = overview.data?.debtors?.total;
  const creditors = overview.data?.creditors?.total;
  const money = (v) => (v == null ? '—' : inr(v));

  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
        <StatCard label="Total debtors" value={money(debtors)} tone="green" />
        <StatCard label="Total creditors" value={money(creditors)} tone="terra" />
        <StatCard label="Net (debtors − creditors)" value={debtors == null || creditors == null ? '—' : inr(debtors - creditors)} />
      </div>
      {overview.error && <div role="alert" className="card p-3 mb-3 text-red-600 text-sm">{overview.error.message}</div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'debtors', label: 'Debtors' }, { key: 'creditors', label: 'Creditors' }]} />
      <CrudPage key={tab} model="dues" title={t('dues')} subtitle={cfg.subtitle} label={cfg.label} addLabel={cfg.addLabel} emptyText={cfg.emptyText}
        fields={fields} columns={columns} sort="-amount" baseQuery={{ side: cfg.side }} defaults={{ side: cfg.side }} onSaved={reload} exportName={tab}
        sortOptions={[{ value: '-amount', label: 'Largest amount first' }, { value: 'name', label: 'Sort: Name (A–Z)' }, { value: '-date', label: 'Newest first' }]} />
    </>
  );
}

export default function DuesPage() {
  return <RoleGuard perm="dues"><Suspense><Dues /></Suspense></RoleGuard>;
}
