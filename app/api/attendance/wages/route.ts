import { withAuth } from '@/lib/api/withAuth';
import { monthWages } from '@/lib/services/attendanceWages';
import { monthQuery } from '@/lib/api/helpers';
import { monthOf, todayIST } from '@/lib/time';

export const dynamic = 'force-dynamic';

/** Days worked this month (and, for those who may see salaries, wages less advance) for the people on the attendance screen: ?month=YYYY-MM&codes=E001,E002 */
export const GET = withAuth('attendance', 'view', (auth) => {
  const month = monthQuery.parse(auth.query.get('month') ?? monthOf(todayIST()));
  const codes = (auth.query.get('codes') ?? '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean).slice(0, 100);
  return monthWages(auth, month, codes);
});
