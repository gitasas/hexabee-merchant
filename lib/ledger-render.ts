/**
 * Server-side helpers shared by the layout preview and the PDF backfill.
 * One place fetches the letterhead and renders a ledger row, so the preview
 * the merchant approves and the file their payers receive cannot be drawn by
 * two different routines.
 */
import { renderInvoicePdf } from './invoice-pdf';
import { ledgerInvoiceDoc, type LedgerRow } from './ledger-invoice-doc';
import type { IssueSettings } from './invoice-issue';

export function backendApi(): { base: string; token: string } | null {
  const base = process.env.ADMIN_API_BASE_URL;
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) return null;
  return { base: base.replace(/\/$/, ''), token };
}

export async function backendGet<T = Record<string, unknown>>(
  api: { base: string; token: string }, path: string, params: Record<string, string>,
): Promise<{ status: number; body: T }> {
  const url = new URL(`${api.base}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { 'X-Internal-Token': api.token }, cache: 'no-store' });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

export async function loadSettings(api: { base: string; token: string }, merchantId: string): Promise<IssueSettings | null> {
  const { status, body } = await backendGet<IssueSettings>(api, '/api/plugin/merchant-invoice-settings', { merchant_id: merchantId });
  return status === 200 ? body : null;
}

export async function renderLedgerRow(row: LedgerRow, settings: IssueSettings, layout?: string | null): Promise<Uint8Array> {
  const rendered = await renderInvoicePdf(ledgerInvoiceDoc(row, settings, layout));
  return rendered.bytes;
}

/**
 * Draw and store the PDFs a merchant's imported rows still lack, ten per
 * backend read, until done or out of time. Shared by the Settings button, the
 * send route, the sync button and the backend's daily call, so all four draw
 * the same document.
 *
 * ⚠️ Stops when a pass stores NOTHING - a row that keeps failing must not
 * spin the loop for ever.
 */
export async function renderPending(
  api: { base: string; token: string }, merchantId: string, budgetMs: number,
): Promise<{ done: number; failed: string[]; remaining: number }> {
  const started = Date.now();
  const failed: string[] = [];
  let done = 0;
  let remaining = 0;
  const settings = await loadSettings(api, merchantId);
  if (!settings) return { done, failed, remaining: -1 };
  while (Date.now() - started < budgetMs) {
    const pending = await backendGet<{ remaining?: number; invoices?: LedgerRow[] }>(
      api, '/api/plugin/merchant-invoices/pdf-pending', { merchant_id: merchantId, limit: '10' });
    if (pending.status !== 200) break;
    remaining = pending.body.remaining ?? 0;
    const rows = (pending.body.invoices ?? []).filter((r) => !failed.includes(r.invoice_number));
    if (!rows.length) break;
    let stored = 0;
    for (const row of rows) {
      if (Date.now() - started >= budgetMs) break;
      try {
        const bytes = await renderLedgerRow(row, settings);
        const res = await fetch(`${api.base}/api/plugin/merchant-invoices/${row.id}/rendered-pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Internal-Token': api.token },
          body: JSON.stringify({ merchant_id: merchantId, pdf_base64: Buffer.from(bytes).toString('base64') }),
        });
        if (res.ok) { stored += 1; done += 1; remaining -= 1; }
        else failed.push(row.invoice_number);
      } catch (err) {
        console.error('[ledger-render] render failed', row.invoice_number, String(err));
        failed.push(row.invoice_number);
      }
    }
    if (!stored) break;
  }
  return { done, failed, remaining: Math.max(0, remaining) };
}
