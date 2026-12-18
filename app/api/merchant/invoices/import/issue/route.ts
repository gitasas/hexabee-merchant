import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { readXlsxSheet } from '@/lib/xlsx-read';
import { buildInvoices, type ImportMapping } from '@/lib/invoice-import';
import { renderInvoicePdf, computePayable } from '@/lib/invoice-pdf';
import { toInvoiceDoc, issueKeyFor, selectsForIssue, type IssueSettings } from '@/lib/invoice-issue';
import { fillRememberedContacts } from '@/lib/payer-contacts';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Issue a chunk of the invoices a spreadsheet describes.
 *
 * Same shape as the invoice send, and for the same reasons:
 *
 * - **A chunk at a time, each row committed before the next is attempted.**
 *   Fifty-six allocate-render-store cycles in one request would pass any
 *   serverless limit, and the merchant would be left with a spinner and no idea
 *   which invoices exist. The browser loops.
 * - **An ordinary failure stops that invoice, not the batch.** The reason comes
 *   back against the row, and the rest still get their turn.
 * - ⚠️ **Nothing is sent.** Issuing creates `source = 'issued'` rows with
 *   `sent_at` NULL; sending stays the separate, resumable step with its own
 *   preview. Half a parent list receiving an invoice while the school believes
 *   everyone did is the worst failure this product has had, and that rule does
 *   not get relaxed because the documents are now ours.
 *
 * ⚠️ **The order is allocate, then render, then store - never the other way.**
 * The number has to be on the document, so it is allocated first; it is
 * allocated by the backend inside one transaction on a locked merchant row, and
 * the ledger is asked whether it is already taken. A crash between allocating
 * and storing leaves a GAP in the series, which is explainable to an
 * accountant. A duplicate is not, and the unique index would collapse the two
 * documents into one row.
 *
 * **Termination.** The caller loops while `issued > 0`. Not while
 * `remaining > 0`: a row that keeps failing would then loop for ever.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_CHUNK = 10;

type Outcome = {
  sheetRow: number;
  payerName: string;
  subjectName: string | null;
  ok: boolean;
  invoiceNumber?: string;
  payable?: number;
  reason?: string;
};

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const base = process.env.ADMIN_API_BASE_URL?.replace(/\/$/, '');
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  const headers = { 'Content-Type': 'application/json', 'X-Internal-Token': token };

  let file: File | null = null;
  let mappingOverride: ImportMapping | null = null;
  let dueDate: string | null = null;
  let issueDate: string | null = null;
  let limit = DEFAULT_CHUNK;
  // ⚠️ Opt-in, and only ever from the screen that showed the two figures
  // side by side. Re-issuing on any difference by default would turn a
  // rounding change into a second invoice for a family that needs none.
  let reissueChanged = false;
  try {
    const form = await req.formData();
    const f = form.get('file');
    if (f instanceof File) file = f;
    const m = form.get('mapping');
    if (typeof m === 'string' && m.trim()) mappingOverride = JSON.parse(m) as ImportMapping;
    const d = form.get('dueDate');
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) dueDate = d;
    const i = form.get('issueDate');
    if (typeof i === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i)) issueDate = i;
    const l = form.get('limit');
    if (typeof l === 'string' && /^\d+$/.test(l)) limit = Math.min(Math.max(1, Number(l)), 25);
    reissueChanged = form.get('reissueChanged') === '1';
  } catch {
    return NextResponse.json({ error: 'invalid_upload' }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: 'no_file' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'too_large' }, { status: 400 });

  let settings: IssueSettings;
  try {
    const res = await fetch(
      `${base}/api/plugin/merchant-invoice-settings?merchant_id=${encodeURIComponent(session.id)}`,
      { headers: { 'X-Internal-Token': token }, cache: 'no-store' }
    );
    if (!res.ok) throw new Error(`status ${res.status}`);
    settings = (await res.json()) as IssueSettings;
  } catch (err) {
    console.error('[import/issue] settings unreachable', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }

  // ⚠️ Refused here as well as at the allocator. A merchant who has not said
  // whether they charge VAT must not get as far as a document, and checking
  // before the loop means their series gains no gaps while they find out.
  if (settings.blockers?.length) {
    return NextResponse.json({ error: 'not_ready', blockers: settings.blockers }, { status: 409 });
  }

  const mapping = mappingOverride ?? (settings.invoice_import_mapping as ImportMapping | null);
  if (!mapping) return NextResponse.json({ error: 'no_mapping' }, { status: 400 });

  const buffer = Buffer.from(await file.arrayBuffer());
  let built;
  let batch: string;
  try {
    const sheet = readXlsxSheet(buffer, mapping.sheet ?? 0);
    batch = sheet.name;
    built = buildInvoices(sheet, mapping);
  } catch (err) {
    console.warn('[import/issue] file or mapping rejected', String(err));
    return NextResponse.json({ error: 'unreadable_file', detail: String(err) }, { status: 400 });
  }

  // ⚠️ **From memory, and only into the blanks.** `merchant_payers` has held a
  // payer's address against their name since the send was built, and until
  // 2026-11-05 only the PDF path consulted it - so a merchant was asked again
  // every month for every row whose own column was empty. After the merge on
  // purpose, and the sheet always wins: see `fillRememberedContacts`.
  built = { ...built, ready: (await fillRememberedContacts(built.ready, session.id, base, token)).rows };

  // Which of this batch already exist, so a second run continues rather than
  // duplicating. The backend refuses a duplicate key anyway - this is what
  // keeps the chunking from re-attempting the same rows for ever.
  const done = new Set<string>();
  const issuedAmount = new Map<string, number>();
  try {
    const res = await fetch(
      `${base}/api/plugin/merchant-invoices/issued-keys?merchant_id=${encodeURIComponent(session.id)}&batch=${encodeURIComponent(batch)}`,
      { headers: { 'X-Internal-Token': token }, cache: 'no-store' }
    );
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = (await res.json()) as {
      issued?: { issue_key: string; amount: number | null }[];
    };
    for (const row of data.issued ?? []) {
      done.add(row.issue_key);
      if (row.amount !== null) issuedAmount.set(row.issue_key, row.amount);
    }
  } catch (err) {
    // ⚠️ Refused rather than assumed empty: assuming nothing is issued yet is
    // exactly how every family gets a second invoice.
    console.error('[import/issue] issued-keys unreadable', String(err));
    return NextResponse.json({ error: 'issued_keys_unreadable' }, { status: 502 });
  }

  // ⚠️ A row whose figure no longer matches the invoice issued from it is
  // issued AGAIN, as a second document, and only when the merchant asked for
  // it (`reissueChanged`). Never silently: an issued invoice is an accounting
  // document the parent already holds, so the correction is a new invoice
  // rather than a quiet edit - which is what their accountant would do anyway.
  //
  // Its key carries a suffix, because `issue_key` is unique per merchant and
  // the original must stay in the ledger: two documents exist, and both are
  // visible, rather than one standing in for the other.
  // ⚠️ The SAME context the preview used, so the figure compared here is the
  // figure the merchant saw and the figure the document will carry. Three
  // different contexts would mean three different totals.
  const previewCtx = {
    number: '', issueDate: new Date().toISOString().slice(0, 10), dueDate: null,
    currency: 'EUR', openingBalance: null, amountInWords: false,
    issuedBy: null, note: null, lang: 'lt' as const,
  };
  const changedKey = (key: string, n: number) => `${key} #${n + 1}`.slice(0, 200);
  // ⚠️ The decision lives in `selectsForIssue`, which says why the two buttons
  // must not share a pass and is pinned by `npm run verify:invoice-issue`.
  // Inline here it was a filter nothing could see fail, and it was wrong.
  const pending = built.ready.filter(row =>
    selectsForIssue(
      issueKeyFor(batch, row),
      computePayable(toInvoiceDoc(row, settings, previewCtx)).payable,
      reissueChanged,
      { has: k => done.has(k), amount: k => issuedAmount.get(k) },
      changedKey
    )
  );
  const chunk = pending.slice(0, limit);

  // ⚠️ **Every invoice must carry a due date, and the whole batch is refused
  // if one would not.** Two independent reasons, and the second is the one
  // that was measured:
  //  - It is the date the reminder schedule runs on. Without it the loop
  //    counts from `created_at` instead, so an invoice payable in three weeks
  //    starts chasing the payer after seven days.
  //  - Centas REQUIRES `apmok_iki` on /documents/create. The writer falls back
  //    to the issue date so a historic row can still go in, but a fallback is
  //    a backstop, not an answer: it tells the merchant's accounting that the
  //    invoice fell due the day it was written, which their ageing report then
  //    repeats back to them.
  // Refused as a batch rather than row by row on purpose - half a month's
  // invoices with a deadline and half without is the inconsistency this is
  // meant to prevent, and the merchant is standing in front of the screen.
  const noDue = chunk.filter(row => !(row.dueDate ?? dueDate));
  if (noDue.length) {
    return NextResponse.json(
      { error: 'no_due_date', rows: noDue.slice(0, 20).map(r => r.sheetRow) },
      { status: 400 }
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const ctx = {
    number: '',
    issueDate: issueDate ?? today,
    dueDate,
    currency: 'EUR',
    // ⚠️ Unknown until the merchant's accounting can be read - see
    // INVOICE_ISSUING.md 2.3. The generator then omits the balance block
    // rather than printing 0,00, and says so in `balanceKnown`.
    openingBalance: null as number | null,
    // Both pending the merchant's answer; the generator supports them already.
    amountInWords: false,
    issuedBy: null as string | null,
    note: null as string | null,
    lang: 'lt' as const,
  };

  const outcomes: Outcome[] = [];
  // Collected and written after the loop, so a slow contact book cannot make
  // the issuing itself slower - and so a failure there costs nothing.
  const remembered: Record<string, unknown>[] = [];
  let issued = 0;

  for (const row of chunk) {
    const label: Outcome = {
      sheetRow: row.sheetRow, payerName: row.payerName,
      subjectName: row.subjectName, ok: false,
    };
    const perRowDue = row.dueDate ?? dueDate;
    try {
      // 1. The number, allocated and committed by the backend.
      const alloc = await fetch(`${base}/api/plugin/merchant-invoices/allocate-number`, {
        method: 'POST', headers,
        body: JSON.stringify({ merchant_id: session.id, issue_date: ctx.issueDate }),
      });
      if (!alloc.ok) {
        const detail = await alloc.json().catch(() => ({}));
        console.error('[import/issue] allocate failed', alloc.status, detail);
        outcomes.push({ ...label, reason: alloc.status === 409 ? 'numbering' : 'upstream' });
        continue;
      }
      const { number, issue_date } = (await alloc.json()) as { number: string; issue_date: string };

      // 2. The document, carrying that exact number.
      const rendered = await renderInvoicePdf(
        toInvoiceDoc(row, settings, { ...ctx, number, issueDate: issue_date, dueDate: perRowDue })
      );

      // 3. The ledger row, with the figure the document states.
      const create = await fetch(`${base}/api/plugin/merchant-invoices/issue`, {
        method: 'POST', headers,
        body: JSON.stringify({
          merchant_id: session.id,
          invoice_number: number,
          issue_key: (() => {
            const key = issueKeyFor(batch, row);
            if (!done.has(key)) return key;
            let n = 1;
            while (done.has(changedKey(key, n))) n += 1;
            return changedKey(key, n);
          })(),
          issue_date,
          due_date: perRowDue,
          // ⚠️ Cents, from the one function that computes the payable. The row
          // and the document cannot disagree, because this is the figure the
          // document printed.
          amount_cents: rendered.payable,
          currency: ctx.currency,
          payer_name: row.payerName,
          payer_email: row.payerEmail,
          payer_email_cc: row.payerEmailCc,
          payer_phone: row.payerPhone,
          payment_purpose: row.subjectName
            ? toInvoiceDoc(row, settings, { ...ctx, number }).paymentPurpose
            : null,
          line_items: row.lines.map(l => ({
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
      if (!create.ok) {
        console.error('[import/issue] create failed', create.status, data);
        outcomes.push({ ...label, reason: 'upstream' });
        continue;
      }
      if (data.ok === false) {
        // Already issued under a key we did not see - a second tab, a retry.
        // Not a failure: the invoice exists, which is what was wanted.
        outcomes.push({ ...label, ok: true, invoiceNumber: data.invoice_number, reason: 'already_issued' });
        issued += 1;
        continue;
      }
      outcomes.push({ ...label, ok: true, invoiceNumber: number, payable: rendered.payable });
      issued += 1;
      // ⚠️ **The contact book must fill from EVERY route, not only the form
      // (2026-11-09).** Gytis: "issisaugoti turi kontaktai ir is excel failo
      // ... visai imanomais budais". A merchant who imports a sheet this
      // month and types one invoice next month should find the person
      // already there - otherwise the memory only knows whoever happened to
      // arrive by the newer path, which is the worst of both.
      //
      // ⚠️ Only where the sheet actually carried an address or a number. A
      // row with neither would otherwise write a name with nothing against
      // it, and that empty row is what the picker would then offer.
      if (row.payerEmail || row.payerPhone) {
        remembered.push({
          merchant_id: session.id,
          name: row.payerName,
          email: row.payerEmail,
          email_cc: row.payerEmailCc,
          phone: row.payerPhone,
        });
      }
    } catch (err) {
      // One invoice's problem, not the batch's.
      console.error('[import/issue] row failed', row.sheetRow, String(err));
      outcomes.push({ ...label, reason: 'render_failed' });
    }
  }

  // ⚠️ After the invoices exist, never before, and never allowed to fail the
  // run: the worst case is a merchant typing a contact they could have
  // picked. Sequential rather than parallel because this is a courtesy, not
  // the work, and a burst of writes is not worth a faster courtesy.
  for (const payer of remembered) {
    try {
      await fetch(`${base}/api/plugin/merchant-payers/remember`, {
        method: 'POST', headers, body: JSON.stringify(payer),
      });
    } catch (err) {
      console.warn('[import/issue] could not remember a customer', String(err));
    }
  }

  const remaining = pending.length - issued;
  console.log(
    `[import/issue] merchant=${session.id} batch=${JSON.stringify(batch)} issued=${issued} ` +
      `failed=${chunk.length - issued} remaining=${remaining}`
  );
  return NextResponse.json({
    ok: true, batch, issued, failed: chunk.length - issued, remaining, outcomes,
  });
}
