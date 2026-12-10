import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';

export const runtime = 'nodejs';

/**
 * "This month continues at N" - asked for by Inga Motuzaitė (2026-12-10), who
 * had already issued up to 162 in her own program. A separate action, never
 * part of the letterhead save, because moving the counter is the one change in
 * that card that cannot be undone. The backend allows forward only, refuses a
 * number already in the ledger, and the next period starts at 1 by itself.
 * Staff may use it, like the rest of the series settings.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const base = process.env.ADMIN_API_BASE_URL;
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });

  const body = (await req.json().catch(() => ({}))) as { next_seq?: unknown };
  const n = Number(body.next_seq);
  if (!Number.isInteger(n) || n < 1 || n > 99999) {
    return NextResponse.json({ error: 'out_of_range' }, { status: 400 });
  }

  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/api/plugin/merchant-invoice-series/next`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': token },
      body: JSON.stringify({ merchant_id: session.id, next_seq: n }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error('[series-next] backend refused', res.status, data);
      const code = data?.detail?.error;
      const known = ['below_issued', 'taken', 'no_prefix', 'out_of_range'];
      return NextResponse.json({ error: known.includes(code) ? code : 'upstream' }, { status: res.status === 409 || res.status === 400 ? res.status : 502 });
    }
    return NextResponse.json({ ok: true, next_invoice_number: data.next_invoice_number ?? null });
  } catch (err) {
    console.error('[series-next] backend unreachable', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
}
