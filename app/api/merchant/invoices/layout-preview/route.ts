import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet, loadSettings, renderLedgerRow } from '@/lib/ledger-render';
import type { LedgerRow } from '@/lib/ledger-invoice-doc';

export const runtime = 'nodejs';

/**
 * "What will my customers receive?" - the settings preview (2026-11-28).
 *
 * Shows one of the merchant's REAL invoices, never a made-up sample: the
 * newest one imported from their accounting, else the newest one issued here.
 * When that row already holds the PDF the payer will get and the layout asked
 * for is the one in force, that stored file is returned as it is - the preview
 * must show what is sent, not a re-drawing of it. Otherwise the row is
 * rendered in the layout asked for, so the merchant can compare before saving.
 *
 * `X-Preview-Source` says which (`stored` | `rendered` | `sample`), and the
 * page prints it, so nobody mistakes a draft for the file on record.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });

  const asked = req.nextUrl.searchParams.get('layout');
  const layout = asked === 'rivile' || asked === 'standard' ? asked : null;
  try {
    const settings = await loadSettings(api, session.id);
    if (!settings) return NextResponse.json({ error: 'settings' }, { status: 502 });
    const inForce = settings.invoice_layout === 'rivile' ? 'rivile' : 'standard';

    const { status, body } = await backendGet<{ invoice: (LedgerRow & { has_pdf?: boolean }) | null }>(
      api, '/api/plugin/merchant-invoices/render-data', { merchant_id: session.id });
    if (status !== 200) return NextResponse.json({ error: 'upstream' }, { status: 502 });

    let row = body.invoice;
    let source = 'rendered';
    if (row && row.has_pdf && (!layout || layout === inForce)) {
      const stored = await backendGet<{ pdf_base64?: string }>(
        api, `/api/plugin/merchant-invoices/${row.id}/stored-pdf`, { merchant_id: session.id });
      if (stored.status === 200 && stored.body.pdf_base64) {
        return pdf(Buffer.from(stored.body.pdf_base64, 'base64'), row.invoice_number, 'stored');
      }
    }
    if (!row) {
      source = 'sample';
      row = {
        id: 'sample', invoice_number: 'PAVYZDYS-1', amount: 60, currency: 'EUR',
        issue_date: new Date().toISOString().slice(0, 10), due_date: null,
        payer_name: 'Vardenis Pavardenis', payer_email: null, payer_phone: null,
        payer_address: null, payer_code: null, payment_purpose: null,
        line_items: [{ description: 'Paslauga', qty: 1, amount: '60.00', price: '60' }],
      };
    }
    const bytes = await renderLedgerRow(row, settings, layout ?? inForce);
    return pdf(Buffer.from(bytes), row.invoice_number, source);
  } catch (err) {
    console.error('[layout-preview] failed', String(err));
    return NextResponse.json({ error: 'render' }, { status: 500 });
  }
}

function pdf(bytes: Buffer, number: string, source: string) {
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${number.replace(/[^\w.-]/g, '_')}.pdf"`,
      'X-Preview-Source': source,
      'X-Invoice-Number': encodeURIComponent(number),
      'Cache-Control': 'no-store',
    },
  });
}
