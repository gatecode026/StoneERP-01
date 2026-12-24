import { withAuth } from '@/lib/api/withAuth';
import { duesSummary } from '@/lib/services/dues';

export const dynamic = 'force-dynamic';

/** Totals for the Debtors / Creditors screen. */
export const GET = withAuth('dues', 'view', (auth) => duesSummary(auth.perm));
