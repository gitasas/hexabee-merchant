import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { applyEstoStatus, estoMacValid } from '@/lib/esto';

export const runtime = 'nodejs';

/**
 * ESTO's status callback. GET is ESTO's default (`json` and `mac` in the query
 * string); POST sends the same two fields form-encoded. Both are accepted,
 * because which one arrives is a setting on the merchant's ESTO account that
 * we do not control.
 *
 * There is no shared header: the MAC is the only authentication, and it is
 * made with the MERCHANT's secret. So, as on the Montonio webhook, the
 * unverified payload is read only to find whose payment it names, that
 * merchant's secret is looked up, and the MAC decides. A forger choosing a
 * reference only chooses which secret they then fail against.
 *
 * Any 2xx/3xx acknowledges; anything else makes ESTO retry. Answer 2xx for
 * anything that is not ours, so ESTO does not retry it for ever.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const json = req.nextUrl.searchParams.get('json');
  const mac = req.nextUrl.searchParams.get('mac');
  if (!json) return NextResponse.json({ ok: true, service: 'esto-callback' });
  return handle(json, mac ?? '');
}

export async function POST(req: NextRequest) {
  let json: string | null = null;
  let mac: string | null = null;
  try {
    const form = await req.formData();
    json = form.get('json')?.toString() ?? null;
    mac = form.get('mac')?.toString() ?? null;
  } catch {
    // Fall back to the query string, never throw before acknowledging.
  }
  json ??= req.nextUrl.searchParams.get('json');
  mac ??= req.nextUrl.searchParams.get('mac');
  if (!json) return NextResponse.json({ error: 'Missing json' }, { status: 400 });
  return handle(json, mac ?? '');
}

async function handle(json: string, mac: string) {
  let payload: { id?: number; status?: string; merchant_reference?: string; amount?: number; is_test?: boolean };
  try {
    payload = JSON.parse(json);
  } catch {
    console.warn('[esto callback] unreadable json');
    return NextResponse.json({ received: true });
  }

  const ref = String(payload.merchant_reference ?? '');
  if (!UUID_RE.test(ref)) {
    console.warn('[esto callback] reference is not a HexaBee payment id', ref);
    return NextResponse.json({ received: true });
  }

  const row = await queryOne<{ esto_secret_key: string | null; provider_payment_id: string | null }>(
    `SELECT m.esto_secret_key, p.provider_payment_id
       FROM merchant_payments p JOIN merchants m ON m.id = p.merchant_id
      WHERE p.id = $1 AND p.provider = 'esto'`,
    [ref]
  );
  if (!row) {
    console.warn('[esto callback] no payment row for', ref);
    return NextResponse.json({ received: true });
  }
  if (!row.esto_secret_key || !estoMacValid(json, row.esto_secret_key, mac)) {
    console.warn('[esto callback] MAC rejected', { ref });
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  // The purchase must be the one we created for this payment.
  if (row.provider_payment_id && payload.id != null && String(payload.id) !== row.provider_payment_id) {
    console.warn('[esto callback] purchase id does not match the payment', { ref, id: payload.id });
    return NextResponse.json({ received: true });
  }

  console.log('[esto callback]', { ref, status: payload.status, amount: payload.amount, is_test: payload.is_test });
  try {
    await applyEstoStatus(ref, String(payload.status ?? ''), payload.amount ?? null);
  } catch (err) {
    console.error('[esto callback] apply failed', String(err));
    return NextResponse.json({ error: 'Temporary failure' }, { status: 500 });
  }
  return NextResponse.json({ received: true });
}
