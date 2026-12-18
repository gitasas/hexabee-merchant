import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { buildManualInvoice, type ManualInvoiceInput } from '@/lib/invoice-manual';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import { toInvoiceDoc, type IssueSettings } from '@/lib/invoice-issue';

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

  // ⚠️ Required, exactly as in the batch (2026-11-04). It is the date the
  // reminder loop counts from, and Centas refuses a document without it. One
  // invoice is not a reason for a different rule.
  const dueDate = (input.dueDate ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return NextResponse.json({ error: 'no_due_date' }, { status: 400 });
  }

  // ⚠️ **An invoice with no way to reach the customer (2026-11-09).** The form
  // would happily issue one from a name alone, and Gytis asked the obvious
  // question: where would it be sent? Either channel will do - an email for
  // the letter, a phone for the SMS, and a garden association's plot owners
  // have only the second - but one of them has to exist, or the document is
  // created and then stranded.
  if (!(input.payerEmail ?? '').trim() && !(input.payerPhone ?? '').trim()) {
    return NextResponse.json({ error: 'no_contact' }, { status: 400 });
  }

  const built = buildManualInvoice({ ...input, dueDate });
  if (!built.ok) {
    return NextResponse.json({ error: built.error, field: built.field }, { status: 400 });
  }

  // The letterhead, and whatever still stops this merchant issuing at all.
  let settings: IssueSettings & { blockers?: string[] };
  try {
    const res = await fetch(
      `${base}/api/plugin/merchant-invoice-settings?merchant_id=${encodeURIComponent(session.id)}`,
      { headers: { 'X-Internal-Token': token }, cache: 'no-store' }
    );
    if (!res.ok) throw new Error(`status ${res.status}`);
    settings = await res.json();
  } catch (err) {
    console.error('[issue-one] settings unreadable', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
  if (settings.blockers?.length) {
    return NextResponse.json({ error: 'not_ready', blockers: settings.blockers }, { status: 409 });
  }

  const today = new Date().toISOString().slice(0, 10);
  const ctx = {
    number: '',
    issueDate: (input as { issueDate?: string }).issueDate?.trim() || today,
    dueDate,
    currency: 'EUR',
    openingBalance: null as number | null,
    amountInWords: false,
    issuedBy: null as string | null,
    note: null as string | null,
    lang: 'lt' as const,
    // The buyer block. Printed only when the merchant typed them, which is
    // what makes an invoice to a company lawful and an invoice to a person
    // unchanged.
    buyerCompanyCode: (input.companyCode ?? '').trim() || null,
    buyerVatCode: (input.vatCode ?? '').trim() || null,
    buyerAddress: (input.address ?? '').trim() || null,
  };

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

  try {
    // 1. The number.
    const alloc = await fetch(`${base}/api/plugin/merchant-invoices/allocate-number`, {
      method: 'POST', headers,
      body: JSON.stringify({ merchant_id: session.id, issue_date: ctx.issueDate }),
    });
    if (!alloc.ok) {
      const detail = await alloc.json().catch(() => ({}));
      console.error('[issue-one] allocate failed', alloc.status, detail);
      return NextResponse.json(
        { error: alloc.status === 409 ? 'numbering' : 'upstream' },
        { status: alloc.status === 409 ? 409 : 502 }
      );
    }
    const { number, issue_date } = (await alloc.json()) as { number: string; issue_date: string };

    // 2. The document.
    const doc = toInvoiceDoc(built.invoice, settings, { ...ctx, number, issueDate: issue_date });
    const rendered = await renderInvoicePdf(doc);

    // 3. The ledger row, carrying the figure the document states.
    const create = await fetch(`${base}/api/plugin/merchant-invoices/issue`, {
      method: 'POST', headers,
      body: JSON.stringify({
        merchant_id: session.id,
        invoice_number: number,
        // ⚠️ **A key of its own, not NULL and not a batch key.** The backend
        // requires one, and the reason is sound: an issued row with no key
        // could be re-issued for ever by a re-imported spreadsheet. That risk
        // does not exist here - nothing re-imports a typed invoice - but
        // weakening the guard for the batch to suit this path would be the
        // wrong trade, so the manual invoice brings its own.
        //
        // ⚠️ `manual:` with a COLON, never a pipe. A batch key is
        // `<sheet name>|<person>` and `issued-keys` matches on that `|`
        // prefix, so a key with no pipe in it can never be mistaken for one
        // belonging to a spreadsheet. Unique per press, which is what lets a
        // merchant legitimately invoice the same person twice in a day.
        issue_key: `manual:${crypto.randomUUID()}`,
        issue_date,
        due_date: dueDate,
        amount_cents: rendered.payable,
        currency: ctx.currency,
        payer_name: built.invoice.payerName,
        payer_email: built.invoice.payerEmail,
        payer_email_cc: built.invoice.payerEmailCc,
        payer_phone: built.invoice.payerPhone,
        payment_purpose: doc.paymentPurpose ?? null,
        line_items: built.invoice.lines.map(l => ({
          description: l.description,
          qty: l.qty ?? null,
          amount: (l.amount / 100).toFixed(2),
          unit: l.unit ?? null,
          unit_price: l.unitPrice != null ? (l.unitPrice / 100).toFixed(2) : null,
        })),
        pdf: Buffer.from(rendered.bytes).toString('base64'),
      }),
    });
    const data = await create.json().catch(() => ({}));
    if (!create.ok || data.ok === false) {
      console.error('[issue-one] create failed', create.status, data);
      return NextResponse.json({ error: 'upstream' }, { status: 502 });
    }

    // ⚠️ **Remembered only once the invoice really exists.** Saving the
    // customer first would leave a merchant with a contact book full of
    // people whose invoice failed to issue. A failure here costs next
    // month's convenience and never this month's invoice, so it is logged
    // and swallowed.
    try {
      await fetch(`${base}/api/plugin/merchant-payers/remember`, {
        method: 'POST', headers,
        body: JSON.stringify({
          merchant_id: session.id,
          name: built.invoice.payerName,
          email: built.invoice.payerEmail,
          email_cc: built.invoice.payerEmailCc,
          phone: built.invoice.payerPhone,
          company_code: ctx.buyerCompanyCode,
          vat_code: ctx.buyerVatCode,
          address: ctx.buyerAddress,
        }),
      });
    } catch (err) {
      console.warn('[issue-one] could not remember the customer', String(err));
    }

    return NextResponse.json({
      ok: true,
      invoice_number: number,
      issue_date,
      due_date: dueDate,
      // Cents, so the screen states what the document states rather than
      // adding the lines up a second time.
      amount_cents: rendered.payable,
      // ⚠️ Nothing has been sent. The merchant sends from the Invoices page,
      // which is the same rule the batch follows - issuing and sending are
      // two decisions and must stay two presses.
      sent: false,
    });
  } catch (err) {
    console.error('[issue-one] failed', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
}
