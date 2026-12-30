import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import type { ManualInvoiceInput } from '@/lib/invoice-manual';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import { toInvoiceDoc } from '@/lib/invoice-issue';
import { createManual, prepareManual } from '@/lib/issue-manual';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Issue ONE invoice, typed by hand.
 *
 * ⚠️ **The same three steps as the batch, in the same order.** Allocate the
 * number, render the document, store the row - see
 * `app/api/merchant/invoices/import/issue`. A crash between them leaves a gap
 * in the merchant's series, which an accountant can be told about, where a
 * duplicate cannot. Nothing here re-derives a figure: `renderInvoicePdf`
 * returns the payable the document printed and that is what the ledger stores.
 *
 * Built after the Inga Motuzaitė demo - a lecturer invoicing a few people has
 * no spreadsheet to import, and the PDF upload path assumes a document she
 * would first have to produce somewhere else.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const base = process.env.ADMIN_API_BASE_URL?.replace(/\/$/, '');
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) {
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }
  const headers = { 'Content-Type': 'application/json', 'X-Internal-Token': token };

  let input: ManualInvoiceInput;
  try {
    input = (await req.json()) as ManualInvoiceInput;
  } catch {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }

  const prepared = await prepareManual(session.id, input, base, token);
  if (!prepared.ok) return NextResponse.json(prepared.body, { status: prepared.status });
  const { built, settings, ctx } = prepared;
  const dueDate = ctx.dueDate;

  // ⚠️ **A correction keeps its number (2026-11-11).** Re-issuing allocated the
  // next number every time, and the series never gives one back. With
  // `replaceId` nothing is allocated: the existing row is read, the document is
  // rendered again under the SAME number and date, and the backend replaces
  // the row in place. Only an issued, unpaid invoice qualifies - the backend
  // enforces it again.
  const replaceId = String((input as { replaceId?: string }).replaceId ?? '').trim();
  const pickedRaw = (input as { issueDate?: string }).issueDate?.trim() ?? '';
  const pickedDate = /^\d{4}-\d{2}-\d{2}$/.test(pickedRaw) ? pickedRaw : '';
  if (replaceId) {
    try {
      const cur = await fetch(
        `${base}/api/plugin/merchant-invoices/${encodeURIComponent(replaceId)}/edit-data?merchant_id=${encodeURIComponent(session.id)}`,
        { headers: { 'X-Internal-Token': token }, cache: 'no-store' }
      );
      const old = await cur.json().catch(() => ({}));
      if (!cur.ok) return NextResponse.json({ error: 'not_found' }, { status: 404 });
      if (!old.editable) return NextResponse.json({ error: old.status === 'paid' ? 'paid' : 'not_issued' }, { status: 409 });
      const doc = toInvoiceDoc(built.invoice, settings, {
        // ⚠️ The date the merchant picked wins (2026-12-10, Inga): the edit
        // form shows a date field, and keeping the old date here meant a
        // changed date never reached the PDF. Only the NUMBER is kept.
        ...ctx, number: old.invoice_number, issueDate: pickedDate || old.issue_date || ctx.issueDate,
      });
      // The stored purpose is already declined ("Už Sofiją Lickan") and cannot
      // be turned back into the name the form asks for, so it is kept unless
      // the merchant typed a new one.
      if (!built.invoice.subjectName && old.payment_purpose) doc.paymentPurpose = old.payment_purpose;
      const rendered = await renderInvoicePdf(doc);
      const rep = await fetch(`${base}/api/plugin/merchant-invoices/${encodeURIComponent(replaceId)}/replace`, {
        method: 'POST', headers,
        body: JSON.stringify({
          merchant_id: session.id,
          amount_cents: rendered.payable,
          due_date: dueDate,
          issue_date: doc.issueDate,
          payer_name: built.invoice.payerName,
          payer_email: built.invoice.payerEmail,
          payer_email_cc: built.invoice.payerEmailCc,
          payer_phone: built.invoice.payerPhone,
          payment_purpose: doc.paymentPurpose ?? null,
          line_items: built.invoice.lines.map(l => ({
            description: l.description, qty: l.qty ?? null, amount: (l.amount / 100).toFixed(2),
            // Kept so "Atnaujinti" reopens the line as issued: without them the
            // form guessed "vnt." and "val." was lost on every correction.
            unit: l.unit ?? null, unit_price: l.unitPrice != null ? (l.unitPrice / 100).toFixed(2) : null,
          })),
          pdf: Buffer.from(rendered.bytes).toString('base64'),
          keep_sent: (input as { keepSent?: boolean }).keepSent === true,
        }),
      });
      const r = await rep.json().catch(() => ({}));
      if (!rep.ok) {
        console.error('[issue-one] replace failed', rep.status, r);
        return NextResponse.json({ error: rep.status === 409 ? 'paid' : 'upstream' }, { status: rep.status === 409 ? 409 : 502 });
      }
      return NextResponse.json({ ok: true, invoice_number: old.invoice_number, replaced: true, sent: false });
    } catch (err) {
      console.error('[issue-one] replace error', String(err));
      return NextResponse.json({ error: 'upstream' }, { status: 502 });
    }
  }

  const issued = await createManual(session.id, prepared, `manual:${crypto.randomUUID()}`, base, token);
  return issued.ok
    ? NextResponse.json(issued.body)
    : NextResponse.json(issued.body, { status: issued.status });
}
