import { buildManualInvoice, type ManualInvoiceInput } from '@/lib/invoice-manual';
import type { ImportedInvoice } from '@/lib/invoice-import';
import { renderInvoicePdf } from '@/lib/invoice-pdf';
import { toInvoiceDoc, type IssueSettings } from '@/lib/invoice-issue';

/**
 * Issuing ONE invoice, shared by the portal's form (`issue-one`) and by an
 * invoice a merchant's AI assistant prepared (`lib/ai-drafts.ts`). Moved out of
 * the route on 2026-12-30 so the two cannot differ on a number, a total or VAT.
 */

type Refused = { ok: false; status: number; body: Record<string, unknown> };

export type ManualContext = {
  number: string; issueDate: string; dueDate: string; currency: string;
  openingBalance: number | null; amountInWords: boolean; issuedBy: string | null;
  note: string | null; lang: 'lt';
  buyerCompanyCode: string | null; buyerVatCode: string | null; buyerAddress: string | null;
};

export type PreparedManual = {
  ok: true;
  built: { ok: true; invoice: ImportedInvoice };
  settings: IssueSettings & { blockers?: string[] };
  ctx: ManualContext;
};

export type IssuedManual = { ok: true; invoiceId: string; body: Record<string, unknown> };

/** Check what was typed and read the letterhead. Creates nothing. */
export async function prepareManual(
  merchantId: string, input: ManualInvoiceInput, base: string, token: string,
  /** The letterhead, when the caller has just read it (a list of invoices). */
  known?: PreparedManual['settings']
): Promise<PreparedManual | Refused> {
  // ⚠️ Required, exactly as in the batch (2026-11-04). It is the date the
  // reminder loop counts from, and Centas refuses a document without it. One
  // invoice is not a reason for a different rule.
  const dueDate = (input.dueDate ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return { ok: false, status: 400, body: { error: 'no_due_date' } };
  }

  // ⚠️ **An invoice with no way to reach the customer (2026-11-09).** The form
  // would happily issue one from a name alone, and Gytis asked the obvious
  // question: where would it be sent? Either channel will do - an email for
  // the letter, a phone for the SMS, and a garden association's plot owners
  // have only the second - but one of them has to exist, or the document is
  // created and then stranded.
  if (!(input.payerEmail ?? '').trim() && !(input.payerPhone ?? '').trim()) {
    return { ok: false, status: 400, body: { error: 'no_contact' } };
  }

  const built = buildManualInvoice({ ...input, dueDate });
  if (!built.ok) {
    return { ok: false, status: 400, body: { error: built.error, field: built.field } };
  }

  // The letterhead, and whatever still stops this merchant issuing at all.
  let settings: IssueSettings & { blockers?: string[] };
  if (known) settings = known;
  else try {
    const res = await fetch(
      `${base}/api/plugin/merchant-invoice-settings?merchant_id=${encodeURIComponent(merchantId)}`,
      { headers: { 'X-Internal-Token': token }, cache: 'no-store' }
    );
    if (!res.ok) throw new Error(`status ${res.status}`);
    settings = await res.json();
  } catch (err) {
    console.error('[issue-manual] settings unreadable', String(err));
    return { ok: false, status: 502, body: { error: 'upstream' } };
  }
  if (settings.blockers?.length) {
    return { ok: false, status: 409, body: { error: 'not_ready', blockers: settings.blockers } };
  }

  const today = new Date().toISOString().slice(0, 10);
  const ctx: ManualContext = {
    number: '',
    issueDate: (input as { issueDate?: string }).issueDate?.trim() || today,
    dueDate,
    currency: 'EUR',
    openingBalance: null,
    amountInWords: false,
    issuedBy: null,
    note: null,
    lang: 'lt',
    // The buyer block. Printed only when the merchant typed them, which is
    // what makes an invoice to a company lawful and an invoice to a person
    // unchanged.
    buyerCompanyCode: (input.companyCode ?? '').trim() || null,
    buyerVatCode: (input.vatCode ?? '').trim() || null,
    buyerAddress: (input.address ?? '').trim() || null,
  };

  return { ok: true, built, settings, ctx };
}

/** Allocate the number, render the document, store the row. Sends nothing. */
export async function createManual(
  merchantId: string, prepared: PreparedManual, issueKey: string, base: string, token: string
): Promise<IssuedManual | Refused> {
  const { built, settings, ctx } = prepared;
  const dueDate = ctx.dueDate;
  const headers = { 'Content-Type': 'application/json', 'X-Internal-Token': token };

  try {
    // 1. The number.
    const alloc = await fetch(`${base}/api/plugin/merchant-invoices/allocate-number`, {
      method: 'POST', headers,
      body: JSON.stringify({ merchant_id: merchantId, issue_date: ctx.issueDate }),
    });
    if (!alloc.ok) {
      const detail = await alloc.json().catch(() => ({}));
      console.error('[issue-manual] allocate failed', alloc.status, detail);
      return { ok: false, status: alloc.status === 409 ? 409 : 502, body: { error: alloc.status === 409 ? 'numbering' : 'upstream' } };
    }
    const { number, issue_date } = (await alloc.json()) as { number: string; issue_date: string };

    // 2. The document.
    const doc = toInvoiceDoc(built.invoice, settings, { ...ctx, number, issueDate: issue_date });
    const rendered = await renderInvoicePdf(doc);

    // 3. The ledger row, carrying the figure the document states.
    const create = await fetch(`${base}/api/plugin/merchant-invoices/issue`, {
      method: 'POST', headers,
      body: JSON.stringify({
        merchant_id: merchantId,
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
        issue_key: issueKey,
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
      console.error('[issue-manual] create failed', create.status, data);
      return { ok: false, status: 502, body: { error: 'upstream' } };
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
          merchant_id: merchantId,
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
      console.warn('[issue-manual] could not remember the customer', String(err));
    }

    return { ok: true, invoiceId: String(data.invoice_id), body: {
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
    } };
  } catch (err) {
    console.error('[issue-manual] failed', String(err));
    return { ok: false, status: 502, body: { error: 'upstream' } };
  }
}
