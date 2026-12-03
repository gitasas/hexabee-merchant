import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';

if (!process.env.MERCHANT_JWT_SECRET) {
  throw new Error('MERCHANT_JWT_SECRET must be set');
}
const SECRET = new TextEncoder().encode(process.env.MERCHANT_JWT_SECRET);

const COOKIE = 'merchant_session';

/**
 * Three roles since 2026-12-03 (Baltijos licėjus):
 * - 'owner' - everything.
 * - 'staff' - shown as **bookkeeper** ("buhalterė"). The stored value kept its
 *   old name so nobody's row had to move; it is what every non-owner was.
 * - 'administrator' - the daily work, but NO aggregate totals (dashboard and
 *   invoices), no accounting export and no accounting keys. The director asked
 *   that the administrator, who chases individual debts, not see the school's
 *   totals. Per-invoice amounts stay visible: chasing a debt needs them.
 *
 * Read with `liveRole` (lib/merchant-role.ts), never from the session alone:
 * the session lasts a week, and a role changed today must apply today.
 */
export type MerchantRole = 'owner' | 'staff' | 'administrator';

export function parseRole(v: unknown): MerchantRole | undefined {
  return v === 'owner' || v === 'staff' || v === 'administrator' ? v : undefined;
}

export type MerchantSession = {
  /**
   * The MERCHANT id, not the user's. Kept under this name deliberately: 28
   * files read `session.id` and every one of them means "which merchant", so
   * renaming it would have been a rewrite rather than a feature (2026-10-05).
   */
  id: string;
  email: string;
  /** Which person is signed in. Null on sessions issued before users existed. */
  userId?: string;
  /**
   * 'owner' may change bank details, fee settings, payment keys and other
   * users. 'staff' may do the daily work and nothing that redirects money.
   *
   * A session minted before roles existed carries none, and is read as an
   * owner: at that point every account had exactly one person in it, so that
   * is what they were. It also means nobody is logged out by this change.
   */
  role?: MerchantRole;
  /**
   * Set only on a session the OPERATOR opened from the admin panel ("open as
   * merchant", 2026-11-28): the admin's email. The portal shows a banner for
   * as long as it is set, and the session lasts an hour, not a week - acting
   * here is acting on a real merchant's real data.
   */
  impersonatedBy?: string;
};

/** The one place that decides what "may change money settings" means. */
export function isOwner(session: MerchantSession | null): boolean {
  return !!session && (session.role ?? 'owner') === 'owner';
}

export async function createSession(merchant: MerchantSession, ttl = '7d'): Promise<string> {
  return new SignJWT({ ...merchant })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(ttl)
    .sign(SECRET);
}

/** One hour: long enough to look around, short enough not to linger in a
 *  browser the operator forgot about. */
export const IMPERSONATION_SECONDS = 60 * 60;

export async function verifySession(token: string): Promise<MerchantSession | null> {
  try {
    const { payload } = await jwtVerify(token, SECRET);
    // A payer token (lib/payer-auth.ts) is signed with the same secret and
    // carries no merchant id; it must never be accepted as a portal session.
    if (payload.kind === 'payer' || typeof payload.id !== 'string') return null;
    const role = parseRole(payload.role);
    return {
      id: payload.id,
      email: payload.email as string,
      userId: typeof payload.userId === 'string' ? payload.userId : undefined,
      role,
      impersonatedBy: typeof payload.impersonatedBy === 'string' ? payload.impersonatedBy : undefined,
    };
  } catch {
    return null;
  }
}

export async function getSession(): Promise<MerchantSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE)?.value;
  if (!token) return null;
  return verifySession(token);
}

export function sessionCookieOptions(token: string, maxAge = 60 * 60 * 24 * 7) {
  return {
    name: COOKIE,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge,
    path: '/',
  };
}
