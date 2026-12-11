import { NextRequest, NextResponse } from 'next/server';
import { checkBuyerEmail, checkIntlPhone } from '@/lib/buyer-contact';
import { randomUUID } from 'crypto';
import { query, queryOne } from '@/lib/db';
import { PLATFORM_FEE_EUR, PROCESSING_FEE_EUR } from '@/app/pay/methods';
import { montonioReference } from '@/lib/payment-reference';
import { findNotice, openNoticeInvoices } from '@/lib/notice';
import { noticePurpose, selectFromNotice } from '@/lib/notice-charge';

// Montonio counterpart of /api/payment/stripe. Same division of labour: this
// route owns the merchant_payments row, the Node backend owns talking to the
// provider.
//
// One difference from the Stripe route, and it matters: the payment id is
// generated *before* calling the backend, because it is sent as Montonio's
// merchantReference. Montonio requires that reference unique per store, and it
// is what comes back on the webhook - so it has to be a value we own, not the
// invoice number, which repeats whenever an invoice is paid on a retry.

type MerchantRow = {
  id: string;
  montonio_access_key: string | null;
  montonio_secret_key: string | null;
  montonio_sandbox: boolean | null;
  payment_rail: string | null;
  fee_mode: string | null;
  pos_fee_payer_max: string | null;
  use_invoice_payment_purpose: boolean | null;
  send_payment_reference: boolean | null;
};

/**
 * What the payer is charged on top of the invoice, in EUR.
 *
 * Flat, and identical for every payment method - that uniformity is the legal
 * basis, not a pricing preference. PSD2 Article 62(4) bans payee charges for
 * instruments covered by the Interchange Fee Regulation (EEA consumer cards)
 * and by SEPA Regulation 260/2012 (credit transfers), so both Montonio methods
 * are caught. A flat platform fee for processing an invoice is a service fee;
 * the moment it varies by method it becomes a prohibited surcharge.
 *
 * Applied here rather than in the browser so the charge cannot be altered by a
 * crafted request, and so there is exactly one place that decides it.
 *
 * **The EUR 0.49 is two fees, and only one of them is negotiable:**
 *
 * - **EUR 0.39 - HexaBee's platform fee.** Always the payer's, on every payment,
 *   whatever the merchant's fee mode says. It is the price of processing the
 *   invoice, and it is the same number HexaBee invoices the merchant monthly in
 *   arrears, so the merchant is passing it straight through.
 * - **EUR 0.10 - the bank cost Montonio bills the merchant.** This is what
 *   `fee_mode` decides. `payer` puts it on the payer (merchant nets zero);
 *   `merchant` absorbs it (merchant nets −EUR 0.10 on a bank payment).
 *
 * So the payer is charged EUR 0.49 or EUR 0.39, never nothing. Both are flat and
 * identical across methods, so Art 62(4) is satisfied either way.
 *
 * On a card the merchant absorbs Montonio's card rate (~EUR 1.11 on EUR 100)
 * regardless - EUR 0.10 is the bank figure, and cards cannot be priced
 * separately without becoming a surcharge.
 *
 * The numbers themselves live in app/pay/methods.ts, shared with every screen
 * that displays them, so the button and the charge cannot drift apart.
 */

/**
 * Whether the payer also covers the EUR 0.10 processing cost for *this* payment.
 *
 * A payment link carries its own choice, made when the link was created, and it
 * overrides the merchant default - that is the whole point of the per-link
 * setting. Resolved from the backend rather than from the request body: the
 * amount a payer is charged must not be decidable by the browser.
 *
 * When a link is named but cannot be read, fall back to *not* charging it.
 * Undercharging by ten cents is a rounding error; charging more than the button
 * the payer just pressed said is the one failure a checkout must never have.
 */
async function payerCoversProcessing(
  merchant: MerchantRow,
  merchantSlug: string,
  payLinkShortId: unknown,
  invoiceAmount: number,
  isCounterPayment: boolean
): Promise<boolean> {
  // At the counter the merchant may set an amount above which they absorb the
  // EUR 0.49 themselves - 49 cents is visible on a small basket and noise on a
  // large one. It is checked before anything else because it is an override:
  // once the basket is over the threshold the payer is not charged, whatever
  // fee_mode or a payment link would otherwise say.
  //
  // Amount, never method. At any given amount the card and the bank cost the
  // payer exactly the same, which is what keeps this a service fee rather than
  // the surcharge PSD2 62(4) prohibits.
  //
  // Counter payments only: an invoice sent by email follows fee_mode whatever
  // it is worth. Strictly greater than, so a basket of exactly the threshold is
  // still the payer's - "up to 16 the customer pays, above it the merchant".
  if (isCounterPayment && merchant.pos_fee_payer_max !== null) {
    const threshold = Number(merchant.pos_fee_payer_max);
    if (Number.isFinite(threshold) && invoiceAmount > threshold) return false;
  }

  const merchantDefault = merchant.fee_mode === 'payer';
  if (typeof payLinkShortId !== 'string' || !payLinkShortId.trim()) return merchantDefault;

  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  if (!base) return false;

  try {
    const res = await fetch(
      `${base}/api/plugin/payment-links/${encodeURIComponent(payLinkShortId.trim())}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return false;
    const link = await res.json();
    // A link belonging to someone else tells us nothing about this payment.
    if (String(link?.merchant_slug ?? '').toLowerCase() !== merchantSlug.toLowerCase()) {
      return false;
    }
    // Links created before the per-link choice existed have no value stored.
    if (link?.fee_mode !== 'merchant' && link?.fee_mode !== 'payer') return merchantDefault;
    return link.fee_mode === 'payer';
  } catch {
    return false;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type LinkRow = {
  merchant_slug?: string | null;
  amount_minor?: number | null;
  reference?: string | null;
  allow_quantity?: boolean | null;
  max_per_order?: number | null;
  remaining?: number | null;
  ask_buyer?: boolean | null;
};

/**
 * The payment link as the backend holds it. 'gone' is a link that exists but
 * may no longer be paid (expired, sold out, disabled); null is "could not
 * look", which an ordinary link survives and a ticket link does not.
 */
async function readPayLink(shortId: string, merchantSlug: string): Promise<LinkRow | 'gone' | null> {
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/plugin/payment-links/${encodeURIComponent(shortId)}`, { cache: 'no-store' });
    if (res.status === 410) return 'gone';
    if (!res.ok) return null;
    const link = (await res.json()) as LinkRow;
    if (String(link?.merchant_slug ?? '').toLowerCase() !== merchantSlug.toLowerCase()) return null;
    return link;
  } catch {
    return null;
  }
}

// merchant_payments.provider holds the payment method type, not the PSP.
const METHOD_TO_PROVIDER: Record<string, string> = {
  paymentInitiation: 'montonio_bank',
  cardPayments: 'montonio_card',
};

export async function POST(req: NextRequest) {
  try {
    const backendUrl = process.env.BACKEND_URL;
    if (!backendUrl) {
      console.error('BACKEND_URL is not set - cannot create payment');
      return NextResponse.json({ error: 'Payment backend not configured' }, { status: 500 });
    }

    const body = await req.json();
    const {
      merchantSlug,
      amount,
      currency,
      reference,
      method,
      preferred_country,
      preferred_provider,
      locale,
      return_url,
      preferred_method,
      payment_link_short_id,
      payment_purpose: purposeFromRequest,
      pos_request_id,
      notice_token,
      invoice_ids,
    } = body;

    if (!merchantSlug) {
      return NextResponse.json({ error: 'Missing merchantSlug' }, { status: 400 });
    }

    const merchant = await queryOne<MerchantRow>(
      `SELECT id, montonio_access_key, montonio_secret_key, montonio_sandbox, payment_rail, fee_mode,
              pos_fee_payer_max, use_invoice_payment_purpose, send_payment_reference
       FROM merchants WHERE slug = $1 AND is_active = true`,
      [String(merchantSlug).toLowerCase()]
    );
    if (!merchant) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    // Whose store this payment settles into. The merchant's own, or - only
    // when the row is flagged for it, which only staging can do - HexaBee's
    // sandbox store, signalled to the backend by sending no keys at all.
    //
    // Never a silent fallback. A merchant with no keys and no flag gets a
    // refusal, not a payment into our account: the pay page already hides its
    // buttons for them, and this route must not honour a crafted request the
    // page would never make. In production that fallback would be HexaBee
    // holding a merchant's money.
    const hasOwnStore = !!merchant.montonio_access_key && !!merchant.montonio_secret_key;
    if (!hasOwnStore && !merchant.montonio_sandbox) {
      return NextResponse.json({ error: 'Bank payments are not set up for this business yet' }, { status: 409 });
    }

    const paymentId = randomUUID();
    const paymentMethod = method === 'cardPayments' ? 'cardPayments' : 'paymentInitiation';

    // ⚠️ A payment notice (hexabee-backend/app/notices.py): several older
    // invoices in ONE payment. Everything that decides money is read here from
    // the ledger - the amount is the sum of the ticked rows still open, never
    // the browser's figure, and a ticked row that is no longer open refuses the
    // payment so nobody pays an invoice twice. Without `notice_token` none of
    // this runs and the route is exactly what it was.
    let notice: { ids: string[]; reference: string; purpose: string; amount: number } | null = null;
    if (typeof notice_token === 'string' && notice_token.trim()) {
      const found = await findNotice(notice_token.trim(), merchant.id);
      if (!found) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const picked = selectFromNotice(await openNoticeInvoices(found), invoice_ids);
      if (!picked.ok) {
        return NextResponse.json({ error: picked.error }, { status: picked.error === 'stale' ? 409 : 400 });
      }
      notice = {
        ids: picked.ids,
        // The oldest ticked invoice. Fee documents and exports key on
        // `reference`, and this one names the right buyer.
        reference: picked.numbers[0],
        purpose: noticePurpose(picked.numbers, found.payer_code, found.payer_name),
        amount: picked.amountCents / 100,
      };
    }

    // ⚠️ Tickets (2026-12-10): a fixed-price link may sell several at once, and
    // what the payer owes is price x quantity - computed HERE from the link,
    // never taken from the browser. The same read closes an older gap: a
    // fixed-amount link used to charge whatever amount the browser sent.
    let ticket: { quantity: number; buyerName: string; buyerEmail: string; buyerPhone: string; purpose: string; reference: string | null } | null = null;
    let linkAmount: number | null = null;
    // A link that asks who is paying (2026-12-11): name and email, no phone.
    let buyer: { name: string; email: string; purpose: string; reference: string | null } | null = null;
    const linkId = !notice && typeof payment_link_short_id === 'string' ? payment_link_short_id.trim() : '';
    if (linkId) {
      const link = await readPayLink(linkId, String(merchantSlug));
      if (link === 'gone') {
        return NextResponse.json({ error: 'link_unavailable' }, { status: 410 });
      }
      const wantsTickets = Number(body.quantity) > 1 || (typeof body.buyer_name === 'string' && body.buyer_name.trim() !== '');
      if (!link && wantsTickets) {
        // Cannot see the price or the seats left: refusing beats guessing.
        return NextResponse.json({ error: 'link_unreadable' }, { status: 503 });
      }
      if (link && typeof link.amount_minor === 'number' && link.amount_minor > 0) {
        linkAmount = link.amount_minor / 100;
        if (link.allow_quantity) {
          const maxPerOrder = Math.max(1, Math.min(Number(link.max_per_order) || 10, 100));
          const quantity = Math.floor(Number(body.quantity) || 1);
          if (quantity < 1 || quantity > maxPerOrder) {
            return NextResponse.json({ error: 'bad_quantity' }, { status: 400 });
          }
          if (link.remaining != null && quantity > link.remaining) {
            return NextResponse.json({ error: 'not_enough_left', remaining: link.remaining }, { status: 409 });
          }
          const buyerName = typeof body.buyer_name === 'string' ? body.buyer_name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
          if (buyerName.length < 2) {
            return NextResponse.json({ error: 'buyer_name_required' }, { status: 400 });
          }
          // Email and phone (2026-12-10): how the organiser reaches a ticket
          // holder, and where the ticket is sent. Same rules as the pay page,
          // from lib/buyer-contact.ts: international phone only, no
          // disposable mailbox. The bank authenticates the payer, not us.
          const emailCheck = checkBuyerEmail(typeof body.buyer_email === 'string' ? body.buyer_email : '');
          if (!emailCheck.ok) {
            return NextResponse.json(
              { error: emailCheck.error === 'email_disposable' ? 'buyer_email_disposable' : 'buyer_email_required' },
              { status: 400 }
            );
          }
          const phoneCheck = checkIntlPhone(typeof body.buyer_phone === 'string' ? body.buyer_phone : '');
          if (!phoneCheck.ok) {
            return NextResponse.json(
              { error: phoneCheck.error === 'phone_local_prefix' ? 'buyer_phone_local_prefix' : 'buyer_phone_required' },
              { status: 400 }
            );
          }
          const buyerEmail = emailCheck.value;
          const buyerPhone = phoneCheck.value;
          linkAmount = (link.amount_minor * quantity) / 100;
          const label = (link.reference ?? '').trim();
          // What the merchant's bank statement shows: event, who, how many.
          const purpose = [label, buyerName, `${quantity} vnt.`].filter(Boolean).join(', ').slice(0, 140);
          ticket = { quantity, buyerName, buyerEmail, buyerPhone, purpose, reference: label || null };
        }
      }
      // ⚠️ Name and email on a link that asks for them (2026-12-11, Inga
      // Motuzaitė: a gift voucher must be sent somewhere, a large donation
      // means contacting the donor about their tax declaration). Fixed or open
      // amount alike; checked here because the page is only a convenience.
      // No phone: nobody needed it. quantity stays NULL, so no tickets.
      if (link && link.ask_buyer && !ticket) {
        const name = typeof body.buyer_name === 'string' ? body.buyer_name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        if (name.length < 2) {
          return NextResponse.json({ error: 'buyer_name_required' }, { status: 400 });
        }
        const emailCheck = checkBuyerEmail(typeof body.buyer_email === 'string' ? body.buyer_email : '');
        if (!emailCheck.ok) {
          return NextResponse.json(
            { error: emailCheck.error === 'email_disposable' ? 'buyer_email_disposable' : 'buyer_email_required' },
            { status: 400 }
          );
        }
        const label = (link.reference ?? '').trim();
        // What the merchant's bank statement shows: what for, and who.
        const purpose = [label, name].filter(Boolean).join(', ').slice(0, 140);
        buyer = { name, email: emailCheck.value, purpose, reference: label || null };
      }
    }

    const invoiceAmount = notice
      ? notice.amount
      : linkAmount ?? Number(String(amount).replace(',', '.'));
    if (!Number.isFinite(invoiceAmount) || invoiceAmount <= 0) {
      return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
    }
    // Whether the fee is the payer's at all: the payment link's own choice if it
    // has one, otherwise the merchant's setting. Read server-side, never trusted
    // from the browser.
    const coversProcessing = await payerCoversProcessing(
      merchant,
      String(merchantSlug),
      notice ? undefined : payment_link_short_id,
      invoiceAmount,
      !notice && typeof pos_request_id === 'string' && UUID_RE.test(pos_request_id)
    );
    // All of it, or none of it (corrected 2026-09-24). "The merchant covers the
    // fee" means the payer's total is the invoice amount - HexaBee still invoices
    // the merchant its EUR 0.39 monthly, and Montonio bills them the EUR 0.10, so
    // nothing about our revenue depends on this flag; only who was asked to pay.
    const feeCharged = coversProcessing ? PLATFORM_FEE_EUR + PROCESSING_FEE_EUR : 0;
    const chargedAmount = Math.round((invoiceAmount + feeCharged) * 100) / 100;

    // What the payer writes in their bank, when the invoice named it itself.
    // Baltijos licėjus print "Už Rytį Černiauską" and reconcile against that,
    // not against the invoice number - it can even name several children. Read
    // from the ledger here rather than taken from the request, for the same
    // reason the fee mode is: the browser must not decide what appears on a
    // parent's bank statement. Falls back to the reference, which is what every
    // merchant had before and still has.
    let paymentDescription: string | undefined =
      typeof reference === 'string' && reference.trim() ? reference.trim() : undefined;
    // Per-merchant and off by default. The extraction rule is general, so an
    // invoice carrying a line like "Už paslaugas" would otherwise have that
    // pushed into the payment purpose in place of its invoice number - a
    // regression for a merchant who never asked for any of this. Switched on
    // from the admin panel, by someone who has seen the merchant's invoice.
    if (merchant.use_invoice_payment_purpose === true && typeof reference === 'string' && reference.trim()) {
      // The ledger wins when it has a row: that purpose was read from the
      // invoice the merchant themselves sent us. A dropped PDF never reaches
      // the ledger, so the payer's own file is the only source on that path.
      if (typeof purposeFromRequest === 'string' && purposeFromRequest.trim()) {
        paymentDescription = purposeFromRequest.trim().slice(0, 140);
      }
      try {
        const row = await queryOne<{ payment_purpose: string | null }>(
          `SELECT payment_purpose
             FROM merchant_invoices
            WHERE merchant_id = $1 AND LOWER(invoice_number) = LOWER($2)
            LIMIT 1`,
          [merchant.id, reference.trim()]
        );
        if (row?.payment_purpose && row.payment_purpose.trim()) {
          paymentDescription = row.payment_purpose.trim();
        }
      } catch (err) {
        // A missing column or an unreadable ledger must not stop a payment over
        // the wording of a description. The reference is a correct fallback.
        console.warn('[montonio] payment_purpose lookup failed, using reference', String(err));
      }
    }

    // A notice composes its own purpose: every ticked number, then the buyer's
    // code and name - what the bookkeeper reconciles by.
    if (notice) paymentDescription = notice.purpose;
    if (ticket) paymentDescription = ticket.purpose;
    if (buyer) paymentDescription = buyer.purpose;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.BACKEND_API_TOKEN) {
      headers['X-Backend-Token'] = process.env.BACKEND_API_TOKEN;
    }

    const res = await fetch(`${backendUrl}/create-montonio-payment`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        amount: chargedAmount,
        currency: currency ?? 'EUR',
        merchant_reference: paymentId,
        // What the payer sees on their bank statement - never our internal id.
        payment_description: paymentDescription,
        // ⚠️ Montonio's STRUCTURED reference - the field Lithuanian state
        // institutions use. Derived HERE and never taken from the browser, for
        // the same reason the fee and the description are: a crafted request
        // must not be able to put a malformed value in the one field that makes
        // the bank refuse the payment. `montonioReference` sends a digits-only
        // code and nothing else; the purpose above is unchanged either way.
        // `preferred_provider` is passed so Revolut, N26 and Wise are skipped:
        // they offer the payer no reference field at all, so sending one there
        // is the risky direction. The code stays in the purpose either way.
        payment_reference: montonioReference(
          paymentDescription,
          merchant.send_payment_reference,
          preferred_provider
        ),
        method: paymentMethod,
        preferred_country,
        preferred_provider,
        locale,
        preferred_method,
        // Built here, not taken from the browser: the payer must come back to
        // the receipt page for *this* payment, and only this route knows its id.
        return_url: `${new URL(req.url).origin}/payment-success?payment_id=${paymentId}`,
        // The merchant's own Montonio store, or nothing for a sandbox-flagged
        // merchant, which the backend takes as its env sandbox store. The guard
        // above is what makes "nothing" safe to send.
        access_key: hasOwnStore ? merchant.montonio_access_key : undefined,
        secret_key: hasOwnStore ? merchant.montonio_secret_key : undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      return NextResponse.json(data, { status: res.status });
    }

    // Only recorded once the provider accepted the order, so a failed create
    // never leaves an orphan row the webhook could never resolve.
    if (notice) {
      // Separate statement so the ordinary insert below stays as it was. The
      // webhook closes every id in `covered_invoice_ids` when this is paid.
      await query(
        `INSERT INTO merchant_payments (id, merchant_id, provider, provider_payment_id, amount, currency, reference, payer_fee, covered_invoice_ids, payment_description, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10, 'initiated', NOW())`,
        [
          paymentId,
          merchant.id,
          METHOD_TO_PROVIDER[paymentMethod] ?? 'montonio_bank',
          data.order_uuid ?? null,
          chargedAmount,
          currency ?? 'EUR',
          notice.reference,
          feeCharged,
          notice.ids,
          notice.purpose,
        ]
      );
      return NextResponse.json({
        ...data,
        invoice_amount: invoiceAmount,
        payer_fee: feeCharged,
        charged_amount: chargedAmount,
      });
    }
    await query(
      `INSERT INTO merchant_payments (id, merchant_id, provider, provider_payment_id, amount, currency, reference, payment_link_short_id, payer_fee, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'initiated', NOW())`,
      [
        paymentId,
        merchant.id,
        METHOD_TO_PROVIDER[paymentMethod] ?? 'montonio_bank',
        data.order_uuid ?? null,
        // What the payer actually paid, which is also what reaches the merchant.
        // The fee inside it is EUR 0.49 or EUR 0.39 depending on the fee mode in
        // force at the time, so do not assume either when recovering the invoice
        // total from this column.
        chargedAmount,
        currency ?? 'EUR',
        ticket ? ticket.reference : buyer ? buyer.reference ?? reference ?? null : reference ?? null,
        // Stripe carries this in session metadata and the Node backend reads it
        // back off the webhook. Montonio's token has no room for our own fields,
        // so the link is remembered on the row instead - without it a paid link
        // stayed at "0 uses" forever, and a max_uses limit never expired.
        typeof payment_link_short_id === 'string' && payment_link_short_id.trim()
          ? payment_link_short_id.trim()
          : null,
        // Recorded so the accounting export can give the invoice amount back
        // out of the gross; it was EUR 0.49 or EUR 0.39 depending on the fee
        // mode at the time, which nothing else remembers.
        feeCharged,
      ]
    );

    // The ticket half on its own statement, so a backend deploy that has not
    // added the columns yet costs the door list, never the payment.
    if (ticket) {
      try {
        await query(
          `UPDATE merchant_payments SET quantity = $2, buyer_name = $3, payment_description = $4 WHERE id = $1`,
          [paymentId, ticket.quantity, ticket.buyerName, ticket.purpose]
        );
        // Email and phone on their own statement: a backend deploy that has
        // not added these columns yet must not cost the name and the count.
        try {
          await query(
            `UPDATE merchant_payments SET buyer_email = $2, buyer_phone = $3 WHERE id = $1`,
            [paymentId, ticket.buyerEmail, ticket.buyerPhone]
          );
        } catch (err) {
          console.error('[montonio] could not record ticket contact', String(err));
        }
      } catch (err) {
        console.error('[montonio] could not record ticket details', String(err));
      }
    }

    // Same shape for a link that asked who is paying. Never fails the payment.
    if (buyer) {
      try {
        await query(
          `UPDATE merchant_payments SET buyer_name = $2, buyer_email = $3, payment_description = $4 WHERE id = $1`,
          [paymentId, buyer.name, buyer.email, buyer.purpose]
        );
      } catch (err) {
        console.error('[montonio] could not record payer details', String(err));
      }
    }

    // POS v2: tie this payment to the amount the till is showing, so the
    // counter screen can flip to "Paid ✓" off the webhook without knowing
    // anything about Montonio. Best-effort - a till that loses its live
    // indicator is a nuisance; a payment that failed to create is not.
    if (typeof pos_request_id === 'string' && UUID_RE.test(pos_request_id)) {
      try {
        await query(
          `UPDATE pos_requests SET status = 'claimed', payment_id = $1
           WHERE id = $2 AND merchant_id = $3 AND status = 'open' AND expires_at > NOW()`,
          [paymentId, pos_request_id, merchant.id]
        );
      } catch (err) {
        console.error('[POS] could not claim request', String(err));
      }
    }

    return NextResponse.json({
      ...data,
      invoice_amount: invoiceAmount,
      payer_fee: feeCharged,
      charged_amount: chargedAmount,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Payment creation failed' },
      { status: 500 }
    );
  }
}
