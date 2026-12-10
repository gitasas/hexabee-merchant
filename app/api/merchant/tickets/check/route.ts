import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { query, queryOne } from '@/lib/db';

/**
 * The door check (2026-12-10). The ticket QR opens
 * /merchant/tickets/check/<code>; that page POSTs here. Marking needs the
 * organiser's own session, so a buyer opening their own QR, or a mail scanner
 * fetching the link, changes nothing - they land on the login page.
 *
 * POST marks the ticket used (once); DELETE undoes a mistaken scan.
 */
type Ticket = {
  seq: number; total: number; holder_name: string | null; checked_in_at: string | null;
  reference: string | null; payment_link_short_id: string | null;
};

async function load(merchantId: string, code: string) {
  return queryOne<Ticket>(
    `SELECT t.seq, t.total, t.holder_name, t.checked_in_at, mp.reference, t.payment_link_short_id
       FROM merchant_tickets t JOIN merchant_payments mp ON mp.id = t.payment_id
      WHERE t.code = $1 AND t.merchant_id = $2`,
    [code, merchantId]
  );
}

function cleanCode(raw: unknown): string | null {
  const c = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z0-9]{8,32}$/.test(c) ? c : null;
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const code = cleanCode(body.code);
  if (!code) return NextResponse.json({ status: 'not_found' });
  // The scanner is opened for one event; a valid ticket for another event of
  // the same merchant must not be let in at this door, and is not marked.
  const link = typeof body.link === 'string' && /^[A-Za-z0-9]{4,32}$/.test(body.link) ? body.link : null;
  try {
    if (link) {
      const t = await load(session.id, code);
      if (!t) return NextResponse.json({ status: 'not_found' });
      if (t.payment_link_short_id !== link) return NextResponse.json({ status: 'other_event', ticket: t });
    }
    const marked = await query<{ checked_in_at: string }>(
      `UPDATE merchant_tickets SET checked_in_at = NOW(), checked_in_by = $3
        WHERE code = $1 AND merchant_id = $2 AND checked_in_at IS NULL RETURNING checked_in_at`,
      [code, session.id, String(session.userId ?? session.id)]
    );
    const t = await load(session.id, code);
    if (!t) return NextResponse.json({ status: 'not_found' });
    return NextResponse.json({ status: marked.length ? 'ok' : 'already', ticket: t });
  } catch (err) {
    console.error('[tickets check] failed', String(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const code = cleanCode(req.nextUrl.searchParams.get('code'));
  if (!code) return NextResponse.json({ status: 'not_found' });
  await query(
    'UPDATE merchant_tickets SET checked_in_at = NULL, checked_in_by = NULL WHERE code = $1 AND merchant_id = $2',
    [code, session.id]
  );
  const t = await load(session.id, code);
  return NextResponse.json({ status: t ? 'undone' : 'not_found', ticket: t });
}
