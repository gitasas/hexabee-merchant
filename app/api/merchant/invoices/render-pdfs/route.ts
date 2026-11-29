import { NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet, renderPending } from '@/lib/ledger-render';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Draw the PDF for invoices imported from accounting that have none
 * (2026-11-28) - ten per call; the page calls again until `remaining` is 0.
 *
 * Rivilė cannot give us the invoice it prints, so without this an imported
 * row goes out with no document. Once stored, the send, the reminders and the
 * ZIP carry it like any other PDF. The backend refuses to overwrite a row that
 * already holds one, so the bookkeeper's own attachment is never replaced.
 *
 * ⚠️ The loop stops when a pass stores NOTHING, not when `remaining` reaches
 * zero - a row that keeps failing would otherwise spin the page for ever. The
 * same rule as the issue screen.
 */
export async function POST() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const r = await renderPending(api, session.id, 40_000);
  if (r.remaining < 0) return NextResponse.json({ error: 'settings' }, { status: 502 });
  return NextResponse.json({ ok: true, ...r });
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const pending = await backendGet<{ remaining?: number }>(
    api, '/api/plugin/merchant-invoices/pdf-pending', { merchant_id: session.id, limit: '1' });
  if (pending.status !== 200) return NextResponse.json({ error: 'upstream' }, { status: 502 });
  return NextResponse.json({ remaining: pending.body.remaining ?? 0 });
}
