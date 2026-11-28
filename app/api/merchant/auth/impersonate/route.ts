import { NextRequest, NextResponse } from 'next/server';
import { callInternal } from '@/lib/payer-auth';
import { createSession, sessionCookieOptions, IMPERSONATION_SECONDS } from '@/lib/merchant-auth';

/**
 * The operator's "open as merchant" link from the admin panel (2026-11-28).
 *
 * The backend decides whether the token is real, unspent and unexpired (two
 * minutes, one use) and whose account it opens - always the owner - and
 * records which admin asked. This route only signs the session, because this
 * app is the one place that holds the session secret.
 *
 * A GET, and it changes state, which this codebase otherwise avoids for links
 * inside emails that scanners prefetch. This link never travels by email: the
 * admin panel opens it in a new tab straight away, and a prefetch would only
 * spend a token nobody else could use.
 *
 * The session is marked `impersonatedBy` and lasts an hour; the portal shows a
 * banner for all of it.
 */
export async function GET(req: NextRequest) {
  const token = (req.nextUrl.searchParams.get('t') ?? '').trim();
  const fail = NextResponse.redirect(new URL('/merchant/login', req.url));
  if (!token) return fail;

  const { status, body } = await callInternal('/api/plugin/merchant/impersonation/consume', { token });
  const b = (body ?? {}) as {
    merchant_id?: string; user_id?: string; email?: string; impersonated_by?: string;
  };
  if (status !== 200 || !b.merchant_id || !b.email || !b.impersonated_by) {
    console.warn('IMPERSONATION_REFUSED', status);
    return fail;
  }

  const session = await createSession(
    { id: b.merchant_id, email: b.email, userId: b.user_id, role: 'owner', impersonatedBy: b.impersonated_by },
    `${IMPERSONATION_SECONDS}s`,
  );
  console.warn('IMPERSONATION_SESSION', b.merchant_id, b.impersonated_by);
  const res = NextResponse.redirect(new URL('/merchant/dashboard', req.url));
  res.cookies.set(sessionCookieOptions(session, IMPERSONATION_SECONDS));
  return res;
}
