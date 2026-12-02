import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi } from '@/lib/ledger-render';

export const maxDuration = 60;

const ACTIONS: Record<string, string> = {
  build: '/api/plugin/merchant-notices/build',
  send: '/api/plugin/merchant-notices/send',
  'send-sms': '/api/plugin/merchant-notices/send-sms',
};

/**
 * Build the notices, or send one chunk of them by email or SMS. The browser
 * calls send repeatedly until `remaining` stops falling, exactly like the
 * invoice batch; the backend owns the sending and the per-notice record.
 * Staff may do this - sending is daily work, like the invoice batch.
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
  if (typeof body.before === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.before)) payload.before = body.before;
  const limit = Number(body.limit);
  if (Number.isFinite(limit)) payload.limit = Math.max(1, Math.min(25, Math.round(limit)));
  if (body.retry_failed === true) payload.retry_failed = true;

  try {
    const res = await fetch(`${api.base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': api.token },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(() => ({ error: `Notice service returned ${res.status}` }));
    return NextResponse.json(out, { status: res.status });
  } catch (err) {
    console.error('[merchant/notices] proxy failed', String(err));
    return NextResponse.json({ error: 'Notice service unreachable' }, { status: 502 });
  }
}
