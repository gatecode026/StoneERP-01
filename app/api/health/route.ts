import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { route } from '@/lib/api/route';
import { connect } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { timingSafeEqual } from 'node:crypto';

export const dynamic = 'force-dynamic';

const version = (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT ?? 'dev').slice(0, 7);

/**
 * Public and secret-free, so a monitor (UptimeRobot, Vercel checks, a load balancer) can call it.
 *   GET /api/health          → the process is up (no database call; always cheap)
 *   GET /api/health?deep=1   → also checks the database answers; 503 when it does not
 */
function authorised(req: Request): boolean {
  const secret = getEnv().CRON_SECRET;
  if (!secret) return false;
  const given = req.headers.get('x-cron-secret') ?? req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const GET = route({ auth: 'none', csrf: false, db: false }, async (ctx) => {
  const body: Record<string, unknown> = { status: 'ok', version, time: new Date().toISOString() };
  if (ctx.query.get('deep') !== '1') return NextResponse.json(body, { headers: { 'cache-control': 'no-store' } });

  const t0 = Date.now();
  try {
    await connect();
    await mongoose.connection.db!.command({ ping: 1 });
    body.db = { ok: true, ms: Date.now() - t0 };
    return NextResponse.json(body, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    // the reason is in the server log (lib/db.ts); the public only learns that it is down. A caller holding CRON_SECRET also gets the reason.
    const reason = authorised(ctx.req) ? { error: `${(e as Error).name}: ${(e as Error).message}` } : {};
    return NextResponse.json({ ...body, status: 'down', db: { ok: false, ms: Date.now() - t0, ...reason } }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
});
