import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { backendApi, renderPending } from '@/lib/ledger-render';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * The backend's daily Rivilė import asks for missing PDFs here (2026-11-29),
 * because only this app renders documents. Server-to-server only.
 *
 * ⚠️ Fails CLOSED when INTERNAL_SERVICE_TOKEN is unset - the one exception to
 * the enforced-when-configured rule, for the same reason as the inbound
 * webhook: a public URL that writes into a merchant's ledger must not be open
 * because somebody forgot a variable.
 */
export async function POST(req: NextRequest) {
  const expected = process.env.INTERNAL_SERVICE_TOKEN ?? '';
  const given = req.headers.get('x-internal-token') ?? '';
  const ok = expected.length > 0 && given.length === expected.length
    && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const merchantId = typeof body?.merchant_id === 'string' ? body.merchant_id : '';
  if (!/^[0-9a-f-]{36}$/i.test(merchantId)) return NextResponse.json({ error: 'merchant_id' }, { status: 400 });

  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const result = await renderPending(api, merchantId, 45_000);
  return NextResponse.json({ ok: true, ...result });
}
