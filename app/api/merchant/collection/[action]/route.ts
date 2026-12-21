import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi } from '@/lib/ledger-render';

export const maxDuration = 60;

const ACTIONS: Record<string, string> = {
  prepare: '/api/plugin/merchant-collection/prepare',
  send: '/api/plugin/merchant-collection/send',
  'send-sms': '/api/plugin/merchant-collection/send-sms',
  handed: '/api/plugin/merchant-collection/handed',
  request: '/api/plugin/merchant-collection/request',
  paid: '/api/plugin/merchant-collection/paid',
};

/**
 * Prepare the warnings, send one chunk of them, or confirm a handover. The
 * browser calls send repeatedly until `remaining` stops falling, exactly like
 * the notice batch. `handed` carries the warning ids the downloaded list held,
 * so a warning that became ready after the download is never marked.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { action } = await params;
  const path = ACTIONS[action];
  if (!path) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* defaults are fine */ }
  const payload: Record<string, unknown> = { merchant_id: session.id };
  const limit = Number(body.limit);
  if (Number.isFinite(limit)) payload.limit = Math.max(1, Math.min(25, Math.round(limit)));
  if (body.retry_failed === true) payload.retry_failed = true;
  if (action === 'request') {
    // The merchant's own consent, ticked on screen; their login email is the
    // contact the collector replies to.
    payload.consent = body.consent === true;
    payload.requester = session.email;
  }
  if (action === 'paid') {
    // The backend checks both: the row must be this merchant's, and the
    // answer one of its two known values.
    payload.invoice_id = String(body.invoice_id ?? '');
    payload.how = String(body.how ?? '');
  }
  if (Array.isArray(body.warning_ids)) {
    payload.warning_ids = body.warning_ids
      .filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x))
      .slice(0, 5000);
  }

  try {
    const res = await fetch(`${api.base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': api.token },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({ error: `Collection service returned ${res.status}` }));
    return NextResponse.json(out, { status: res.status });
  } catch (err) {
    console.error('[merchant/collection] proxy failed', String(err));
    return NextResponse.json({ error: 'Collection service unreachable' }, { status: 502 });
  }
}
