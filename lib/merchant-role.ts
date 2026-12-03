import { queryOne } from '@/lib/db';
import { parseRole, type MerchantRole, type MerchantSession } from '@/lib/merchant-auth';

/**
 * The signed-in person's role as the database says it NOW.
 *
 * The session carries a role too, but a session lasts a week: an owner who
 * turns their administrator's role down today must not have to wait for her
 * cookie to expire. So the routes that hide totals or the accounting keys ask
 * here. An operator's "open as merchant" session is an owner by definition.
 * A session from before users existed carries no userId and stays an owner,
 * the same reading `isOwner` gives it.
 */
export async function liveRole(session: MerchantSession): Promise<MerchantRole> {
  if (session.impersonatedBy) return 'owner';
  if (session.userId) {
    try {
      const row = await queryOne<{ role: string }>(
        'SELECT role FROM merchant_users WHERE id = $1 AND merchant_id = $2',
        [session.userId, session.id]
      );
      const r = parseRole(row?.role);
      if (r) return r;
    } catch (err) {
      console.error('[merchant-role] could not read the role, using the session', String(err));
    }
  }
  return session.role ?? 'owner';
}

/** Totals across invoices or payments - the dashboard figures, the
 *  outstanding sum, the accounting export. */
export function seesTotals(role: MerchantRole): boolean {
  return role !== 'administrator';
}

/** Centas and Rivilė keys: the owner and the bookkeeper, who holds them. */
export function managesAccountingKeys(role: MerchantRole): boolean {
  return role !== 'administrator';
}
