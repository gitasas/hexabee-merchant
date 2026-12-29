import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { refreshEstoPayment } from '@/lib/esto';
import { leadForReceipt } from '@/lib/payer-lead';

/**
 * Receipt data for a payment that did not go through Stripe.
 *
 * /payment-success was written against a Stripe session, so this returns the
 * same shape from merchant_payments rather than giving the Montonio rail its own
 * success screen. A payer who has just paid should see the same page and get the
 * same receipt whichever rail carried the money.
 */
type Row = {
  id: string;
  provider: string;
  provider_payment_id: string | null;
  amount: string | null;
  currency: string | null;
  reference: string | null;
  status: string;
  created_at: string;
  payer_fee: string | null;
  business_name: string | null;
  company_code: string | null;
  merchant_slug: string | null;
  use_invoice_payment_purpose: boolean | null;
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ paymentId: string }> }
) {
  const { paymentId } = await params;

  // merchant_payments.id is a uuid column: anything else throws in Postgres.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentId)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // An ESTO payer is back before ESTO's asynchronous callback, more often than
  // not. Ask ESTO itself rather than letting the page run out of polls and
  // call a signed contract "not paid". Does nothing for any other provider.
  await refreshEstoPayment(paymentId).catch(() => undefined);

  try {
    const row = await queryOne<Row>(
      `SELECT p.id, p.provider, p.provider_payment_id, p.amount, p.currency, p.reference,
              p.status, p.created_at, p.payer_fee,
              m.business_name, m.company_code, m.slug AS merchant_slug,
              m.use_invoice_payment_purpose
       FROM merchant_payments p
       JOIN merchants m ON m.id = p.merchant_id
       WHERE p.id = $1`,
      [paymentId]
    );
    if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // What the payer's bank statement will actually say. The receipt and the
    // statement describe one payment, so they must not disagree: for a merchant
    // whose payments carry the purpose printed on the invoice, a receipt headed
    // "Paskirtis: BL2606025" names something the bank will never show
    // (2026-10-05). Looked up under the same condition /api/payment/montonio
    // applies before it sends that purpose, so the two cannot drift.
    let paymentPurpose: string | null = null;
    if (row.use_invoice_payment_purpose === true && row.reference) {
      try {
        const inv = await queryOne<{ payment_purpose: string | null }>(
          `SELECT i.payment_purpose
             FROM merchant_invoices i
             JOIN merchant_payments p ON p.merchant_id = i.merchant_id
            WHERE p.id = $1 AND LOWER(i.invoice_number) = LOWER($2)
            LIMIT 1`,
          [paymentId, row.reference]
        );
        paymentPurpose = inv?.payment_purpose?.trim() || null;
      } catch (err) {
        // The receipt is worth more than this one line. Fall back to showing
        // the reference, which is what every receipt showed before.
        console.warn('[receipt] purpose lookup failed', String(err));
      }
    }

    // A payment notice paid several invoices at once: the receipt names all of
    // them and the purpose that actually went to the bank. Its own query, so a
    // missing column (backend deploy pending) costs only this.
    let reference = row.reference ?? '';
    let noticeToken: string | null = null;
    try {
      const n = await queryOne<{ description: string | null; numbers: string | null; token: string | null }>(
        `SELECT p.payment_description AS description,
                (SELECT n.token FROM merchant_notices n
                   JOIN merchant_invoices i ON i.notice_id = n.id
                  WHERE i.id = p.covered_invoice_ids[1]) AS token,
                (SELECT string_agg(i.invoice_number, ', ' ORDER BY i.issue_date NULLS LAST, i.invoice_number)
                   FROM merchant_invoices i
                  WHERE i.merchant_id = p.merchant_id AND i.id = ANY(p.covered_invoice_ids)) AS numbers
           FROM merchant_payments p
          WHERE p.id = $1 AND p.covered_invoice_ids IS NOT NULL`,
        [paymentId]
      );
      if (n) {
        if (n.numbers) reference = n.numbers;
        paymentPurpose = n.description?.trim() || paymentPurpose;
        noticeToken = n.token;
      }
    } catch (err) {
      console.warn('[receipt] notice lookup failed', String(err));
    }

    // Tickets: the receipt IS the ticket, so it names the buyer and the count.
    // Own query - a missing column costs these lines, not the receipt.
    let tickets: { quantity: number; buyer_name: string | null } | null = null;
    let eventInfo: { starts_at: string | null; venue: string | null; image_url: string | null } | null = null;
    try {
      const tk = await queryOne<{ quantity: number | null; buyer_name: string | null; description: string | null; short_id: string | null }>(
        `SELECT quantity, buyer_name, payment_description AS description, payment_link_short_id AS short_id
           FROM merchant_payments WHERE id = $1 AND quantity IS NOT NULL`,
        [paymentId]
      );
      if (tk?.quantity) {
        tickets = { quantity: tk.quantity, buyer_name: tk.buyer_name };
        paymentPurpose = tk.description?.trim() || paymentPurpose;
        // The event's date, venue and picture. Read from the endpoint that
        // answers whatever the link's status - a sold-out link still has
        // tickets that must say when and where.
        const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
        if (tk.short_id && base) {
          try {
            const ev = await fetch(`${base}/api/plugin/payment-links/${encodeURIComponent(tk.short_id)}/event`, { cache: 'no-store' });
            if (ev.ok) {
              const e = await ev.json();
              eventInfo = {
                starts_at: e.event_starts_at ?? null,
                venue: e.event_venue ?? null,
                image_url: e.has_image ? `/api/pay/payment-link/${encodeURIComponent(tk.short_id)}/image` : null,
              };
            }
          } catch (err) {
            console.warn('[receipt] event lookup failed', String(err));
          }
        }
      }
    } catch (err) {
      console.warn('[receipt] ticket lookup failed', String(err));
    }

    // Who paid, when the link asked for it (2026-12-11) - a donation or a
    // voucher receipt names its payer. Tickets carry the name on their own line.
    let payerName: string | null = null;
    if (!tickets) {
      try {
        const pn = await queryOne<{ buyer_name: string | null }>(
          'SELECT buyer_name FROM merchant_payments WHERE id = $1', [paymentId]
        );
        payerName = pn?.buyer_name?.trim() || null;
      } catch (err) {
        console.warn('[receipt] payer name lookup failed', String(err));
      }
    }

    // The question after a payment. Masked address only: this route is public.
    const lead = await leadForReceipt(paymentId).catch(err => {
      console.warn('[receipt] lead lookup failed', String(err));
      return null;
    });

    const amountTotal = row.amount != null ? Math.round(Number(row.amount) * 100) : null;
    // What the payer was charged on top of the invoice. Rows written before the
    // column existed have null here, and the receipt then shows the total only
    // rather than guess at a split.
    const payerFee = row.payer_fee != null ? Math.round(Number(row.payer_fee) * 100) : null;

    return NextResponse.json({
      id: row.provider_payment_id ?? row.id,
      amount_total: amountTotal,
      currency: row.currency,
      payment_status: row.status === 'paid' ? 'paid' : row.status,
      created: Math.floor(new Date(row.created_at).getTime() / 1000),
      // The payer's accountant needs a document for the fee, and the fee is
      // collected by the merchant, not by HexaBee - the whole charged amount lands
      // in the merchant's account. The receipt therefore itemises the invoice
      // and the fee, and names the merchant (with company code) as the recipient
      // of both.
      payer_fee: payerFee,
      invoice_amount: amountTotal != null && payerFee != null ? amountTotal - payerFee : null,
      metadata: {
        reference,
        // Set only for a notice payment: "try again" goes back to the notice,
        // not to one invoice of it.
        notice_token: noticeToken,
        // Set only for a ticket purchase through a quantity payment link.
        ticket_quantity: tickets?.quantity ?? null,
        ticket_buyer: tickets?.buyer_name ?? null,
        // Set when a non-ticket payment link asked who is paying.
        payer_name: payerName,
        ticket_event_starts_at: eventInfo?.starts_at ?? null,
        ticket_event_venue: eventInfo?.venue ?? null,
        ticket_event_image: eventInfo?.image_url ?? null,
        // Null unless this merchant's payments really carry it. The receipt then
        // shows it as the purpose and keeps the reference on its own line - the
        // payer's own accounting still needs to know which invoice was paid.
        payment_purpose: paymentPurpose,
        merchant: row.business_name ?? '',
        merchant_company_code: row.company_code ?? '',
        method: row.provider,
        // So a payer who cancelled at the bank has somewhere to go back to.
        merchant_slug: row.merchant_slug ?? '',
      },
      customer_details: null,
      lead,
    });
  } catch (err) {
    console.error('[receipt] lookup failed', String(err));
    return NextResponse.json({ error: 'Lookup failed' }, { status: 500 });
  }
}
