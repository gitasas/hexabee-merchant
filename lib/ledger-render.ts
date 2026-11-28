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
