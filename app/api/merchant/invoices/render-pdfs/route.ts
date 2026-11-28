import { NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet, loadSettings, renderLedgerRow } from '@/lib/ledger-render';
import type { LedgerRow } from '@/lib/ledger-invoice-doc';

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

  const settings = await loadSettings(api, session.id);
  if (!settings) return NextResponse.json({ error: 'settings' }, { status: 502 });

  const pending = await backendGet<{ remaining?: number; invoices?: LedgerRow[] }>(
    api, '/api/plugin/merchant-invoices/pdf-pending', { merchant_id: session.id, limit: '10' });
  if (pending.status !== 200) return NextResponse.json({ error: 'upstream' }, { status: 502 });

  let done = 0;
  const failed: string[] = [];
  for (const row of pending.body.invoices ?? []) {
    try {
      const bytes = await renderLedgerRow(row, settings);
      const res = await fetch(`${api.base}/api/plugin/merchant-invoices/${row.id}/rendered-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Token': api.token },
        body: JSON.stringify({ merchant_id: session.id, pdf_base64: Buffer.from(bytes).toString('base64') }),
      });
      if (res.ok) done += 1;
      else failed.push(row.invoice_number);
    } catch (err) {
      console.error('[render-pdfs] render failed', row.invoice_number, String(err));
      failed.push(row.invoice_number);
    }
  }
  const remaining = Math.max(0, (pending.body.remaining ?? 0) - done);
  return NextResponse.json({ ok: true, done, failed, remaining });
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
