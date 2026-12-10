import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { query, queryOne } from '@/lib/db';
import { estoSchedulesFor } from '@/lib/esto';

/**
 * Start an ESTO "Mokėti dalimis arba vėliau" payment.
 *
 * Same division of labour as /api/payment/montonio: this route owns the
 * merchant_payments row and decides the amount; the Node backend talks to ESTO.
 *
 * ⚠️ The payer is charged the invoice amount and nothing else, whatever
 * fee_mode or a payment link says. The 0,49 EUR is the merchant's on this
 * method and must never travel inside the ESTO amount - there it would be a
 * cost of credit. payer_fee is therefore always 0 on these rows.
 */

type MerchantRow = {
  id: string;
  esto_shop_id: string | null;
  esto_secret_key: string | null;
  business_country: string | null;
  esto_methods: unknown;
  enabled_methods: unknown;
  use_invoice_payment_purpose: boolean | null;
};

export async function POST(req: NextRequest) {
  try {
    const backendUrl = process.env.BACKEND_URL;
    if (!backendUrl) {
      console.error('BACKEND_URL is not set - cannot create an ESTO payment');
      return NextResponse.json({ error: 'Payment backend not configured' }, { status: 500 });
    }

    const body = await req.json().catch(() => null);
    const merchantSlug = String(body?.merchantSlug ?? '').toLowerCase();
    if (!merchantSlug) return NextResponse.json({ error: 'Missing merchantSlug' }, { status: 400 });

    const merchant = await queryOne<MerchantRow>(
      `SELECT id, esto_shop_id, esto_secret_key, esto_methods, enabled_methods, use_invoice_payment_purpose, business_country
         FROM merchants WHERE slug = $1 AND is_active = true`,
      [merchantSlug]
    );
    if (!merchant) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    // The same three conditions /api/pay/[slug] applies before showing the
    // button: keys stored, method switched on, and at least one schedule we
    // are willing to offer. A crafted request gets no further than the page.
    const enabled = Array.isArray(merchant.enabled_methods) ? merchant.enabled_methods : [];
    const schedules = estoSchedulesFor(merchant.esto_methods);
    if (!merchant.esto_shop_id || !merchant.esto_secret_key || !enabled.includes('esto') || !schedules.length) {
      return NextResponse.json({ error: 'Instalments are not available for this business' }, { status: 409 });
    }

    const amount = Math.round(Number(String(body?.amount ?? '').replace(',', '.')) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
    }

    const reference = typeof body?.reference === 'string' && body.reference.trim() ? body.reference.trim() : null;

    // What the merchant will recognise on ESTO's side: the invoice's own
    // purpose when the merchant uses it, otherwise the reference. Read from
    // the ledger, never from the browser, as on the Montonio route.
    let message: string | undefined = reference ?? undefined;
    if (merchant.use_invoice_payment_purpose === true && reference) {
      try {
        const row = await queryOne<{ payment_purpose: string | null }>(
          `SELECT payment_purpose FROM merchant_invoices
            WHERE merchant_id = $1 AND LOWER(invoice_number) = LOWER($2) LIMIT 1`,
          [merchant.id, reference]
        );
        if (row?.payment_purpose?.trim()) message = `${reference} ${row.payment_purpose.trim()}`;
      } catch (err) {
        console.warn('[esto] purpose lookup failed, using reference', String(err));
      }
    }

    const paymentId = randomUUID();
    const origin = new URL(req.url).origin;
    const receipt = `${origin}/payment-success?payment_id=${paymentId}`;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.BACKEND_API_TOKEN) headers['X-Backend-Token'] = process.env.BACKEND_API_TOKEN;

    const res = await fetch(`${backendUrl}/create-esto-purchase`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        shop_id: merchant.esto_shop_id,
        secret_key: merchant.esto_secret_key,
        amount,
        reference: paymentId,
        message,
        return_url: receipt,
        // A payer who backs out lands on the same receipt page, which reads the
        // status and offers the way back - one page that tells the truth.
        cancel_url: receipt,
        notification_url: `${origin}/api/payments/webhooks/esto`,
        display_schedule_types: schedules,
        // ESTO runs one API per region; the shop lives in the merchant's.
        country: merchant.business_country,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.purchase_url) {
      console.error('[esto] purchase not created', res.status, JSON.stringify(data)?.slice(0, 300));
      return NextResponse.json({ error: 'Could not start the instalment payment' }, { status: 502 });
    }

    // Recorded only once ESTO accepted, so a failed create leaves no orphan row.
    await query(
      `INSERT INTO merchant_payments (id, merchant_id, provider, provider_payment_id, amount, currency, reference, payment_link_short_id, payer_fee, status, created_at)
       VALUES ($1, $2, 'esto', $3, $4, 'EUR', $5, $6, 0, 'initiated', NOW())`,
      [
        paymentId,
        merchant.id,
        data.purchase_id != null ? String(data.purchase_id) : null,
        amount,
        reference,
        typeof body?.payment_link_short_id === 'string' && body.payment_link_short_id.trim()
          ? body.payment_link_short_id.trim()
          : null,
      ]
    );

    return NextResponse.json({ payment_url: data.purchase_url, charged_amount: amount, payer_fee: 0 });
  } catch (err) {
    console.error('[esto] payment creation failed', String(err));
    return NextResponse.json({ error: 'Payment creation failed' }, { status: 500 });
  }
}
