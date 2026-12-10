import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { query } from '@/lib/db';

/**
 * The door list for a ticket link: every paid purchase, with the name the
 * buyer gave and how many tickets it bought. Scoped to the session's merchant,
 * so a guessed short id from someone else's link returns nothing.
 */
type Row = {
  id: string;
  buyer_name: string | null;
  buyer_email?: string | null;
  buyer_phone?: string | null;
  quantity: number | null;
  amount: string | null;
  currency: string | null;
  reference: string | null;
  created_at: string;
};

export async function GET(_req: NextRequest, { params }: { params: Promise<{ shortId: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { shortId } = await params;
  if (!/^[A-Za-z0-9]{4,32}$/.test(shortId)) return NextResponse.json({ rows: [] });

  try {
    const sql = (contact: boolean) =>
      `SELECT id, buyer_name, ${contact ? 'buyer_email, buyer_phone,' : ''} quantity, amount, currency, reference, created_at
         FROM merchant_payments
        WHERE merchant_id = $1 AND payment_link_short_id = $2 AND status = 'paid'
        ORDER BY LOWER(COALESCE(buyer_name, '')), created_at`;
    // Email and phone arrived a deploy later; a missing column costs those two
    // columns, not the list.
    let rows: Row[];
    try {
      rows = await query<Row>(sql(true), [session.id, shortId]);
    } catch (err) {
      if (!/buyer_(email|phone)/.test(String(err))) throw err;
      rows = await query<Row>(sql(false), [session.id, shortId]);
    }
    // Door check-ins per payment (merchant_tickets). Separate and optional: a
    // missing table costs the column, never the list.
    const arrived = new Map<string, number>();
    try {
      const c = await query<{ payment_id: string; n: string }>(
        `SELECT payment_id, COUNT(*) FILTER (WHERE checked_in_at IS NOT NULL) AS n
           FROM merchant_tickets WHERE merchant_id = $1 AND payment_link_short_id = $2
          GROUP BY payment_id`,
        [session.id, shortId]
      );
      for (const x of c) arrived.set(x.payment_id, Number(x.n));
    } catch (err) {
      console.warn('[payment-link list] check-ins unreadable', String(err));
    }
    return NextResponse.json({
      rows: rows.map(r => ({
        checked_in: arrived.get(r.id) ?? 0,
        id: r.id,
        buyer_name: r.buyer_name,
        buyer_email: r.buyer_email ?? null,
        buyer_phone: r.buyer_phone ?? null,
        quantity: r.quantity ?? 1,
        amount: r.amount != null ? Number(r.amount) : null,
        currency: r.currency ?? 'EUR',
        reference: r.reference,
        created_at: r.created_at,
      })),
    });
  } catch (err) {
    // Most likely the quantity/buyer_name columns are not there yet. Say so
    // rather than show an empty list that reads as "nobody paid".
    console.error('[payment-link list] failed', String(err));
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }
}
