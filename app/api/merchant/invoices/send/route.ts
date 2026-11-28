import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet, loadSettings, renderLedgerRow } from '@/lib/ledger-render';
import type { LedgerRow } from '@/lib/ledger-invoice-doc';

export const maxDuration = 60;

/**
 * ⚠️ Rows imported from the merchant's accounting arrive with no PDF (Rivilė
 * cannot give its printed invoice), so before a chunk is sent the missing
 * documents are drawn - otherwise a new day's import would go out bare while
 * the backlog carried a PDF. Bounded in time so the send itself still runs;
 * a large backlog belongs to the "Create PDFs" button in Settings, which this
 * only tops up after. Never fails the send: a letter without its attachment
 * still carries the pay link and the breakdown.
 */
async function topUpPdfs(merchantId: string, budgetMs: number): Promise<void> {
  const api = backendApi();
  if (!api) return;
  const started = Date.now();
  try {
    const settings = await loadSettings(api, merchantId);
    if (!settings) return;
    while (Date.now() - started < budgetMs) {
      const pending = await backendGet<{ invoices?: LedgerRow[] }>(
        api, '/api/plugin/merchant-invoices/pdf-pending', { merchant_id: merchantId, limit: '10' });
      const rows = pending.status === 200 ? pending.body.invoices ?? [] : [];
      if (!rows.length) return;
      let stored = 0;
      for (const row of rows) {
        if (Date.now() - started >= budgetMs) return;
        const bytes = await renderLedgerRow(row, settings);
        const res = await fetch(`${api.base}/api/plugin/merchant-invoices/${row.id}/rendered-pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Internal-Token': api.token },
          body: JSON.stringify({ merchant_id: merchantId, pdf_base64: Buffer.from(bytes).toString('base64') }),
        });
        if (res.ok) stored += 1;
      }
      if (!stored) return;
    }
  } catch (err) {
    console.error('[merchant/invoices/send] PDF top-up failed', String(err));
  }
}

// Send one chunk of a batch. The browser calls this repeatedly until nothing is
// left, which is what keeps a sixty-invoice send inside every timeout between
// here and Resend, and what makes an interruption cost one chunk instead of a
// batch. The Python backend owns the sending, the per-invoice record and the
// decision about when to stop.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let limit = 10;
  try {
    const body = await req.json();
    const n = Number(body?.limit);
    if (Number.isFinite(n)) limit = Math.max(1, Math.min(25, Math.round(n)));
  } catch { /* the default chunk is fine */ }

  const baseUrl = process.env.ADMIN_API_BASE_URL;
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN;
  if (!baseUrl || !internalToken) {
    return NextResponse.json(
      { error: 'Server misconfigured: ADMIN_API_BASE_URL / INTERNAL_SERVICE_TOKEN not set' },
      { status: 500 }
    );
  }

  await topUpPdfs(session.id, 25_000);

  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/plugin/merchant-invoices/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': internalToken },
      body: JSON.stringify({ merchant_id: session.id, limit }),
    });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = { error: `Send service returned ${res.status}` };
    }
    return NextResponse.json(body, { status: res.status });
  } catch (err) {
    console.error('[merchant/invoices/send] proxy failed', String(err));
    return NextResponse.json({ error: 'Send service unreachable' }, { status: 502 });
  }
}
