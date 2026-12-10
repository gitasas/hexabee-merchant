import { createHash, timingSafeEqual } from 'crypto';
import { query, queryOne } from '@/lib/db';

/**
 * ESTO "Mokėti dalimis arba vėliau" - the rules shared by the payment route,
 * the callback and the receipt. See the parent repo's ESTO_INTEGRATION.md.
 *
 * - The merchant contracts with ESTO and ESTO pays the merchant. HexaBee never
 *   holds the money and takes no commission from ESTO (that would be credit
 *   intermediation, and an SEIS problem).
 * - The payer is charged the invoice amount and NOTHING else. The 0,49 EUR is
 *   the merchant's on this method, whatever fee_mode says, and must never be
 *   folded into the amount sent to ESTO: inside the credit it would be a cost
 *   of credit. HexaBee invoices the merchant 0,49 EUR per paid ESTO payment.
 */

// The 0,49 EUR itself lives in app/pay/methods.ts (client-safe), beside the
// Montonio fee, so the dashboard and the export read one number.
export { ESTO_MERCHANT_FEE_EUR } from '@/app/pay/methods';

/**
 * The schedules a payer may be offered. Both are "no additional fees" by
 * ESTO's own definition (ESTO 3 = ESTO_X; Pay Later = pay within 30 days),
 * which is what makes the checkout line "be papildomų mokesčių" true.
 * REGULAR hire purchase carries interest and a contract fee, and ESTO_PAY is a
 * bank payment we already offer through Montonio - both left out on purpose.
 */
export const ESTO_SCHEDULES = ['ESTO_X', 'PAY_LATER'] as const;

/** The offered schedules this merchant actually has, from their validated methods. */
export function estoSchedulesFor(methods: unknown): string[] {
  const have = new Set(
    (Array.isArray(methods) ? methods : [])
      .map(m => (m && typeof m === 'object' ? (m as { schedule_type?: unknown }).schedule_type : null))
      .filter((s): s is string => typeof s === 'string')
  );
  return ESTO_SCHEDULES.filter(s => have.has(s));
}

/** UPPERCASE(SHA-512(trim(json) + secret)), over the raw string, constant-time. */
export function estoMacValid(json: string, secret: string, mac: string): boolean {
  if (!json || !secret || !mac) return false;
  const computed = createHash('sha512').update(json.trim() + secret).digest('hex').toUpperCase();
  const a = Buffer.from(computed);
  const b = Buffer.from(mac.trim().toUpperCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PaidRow = { merchant_id: string; reference: string | null; payment_link_short_id: string | null };

/**
 * Apply an ESTO status to our payment row. Idempotent: ESTO redelivers until
 * it gets a 2xx, and the receipt page may read the same status first.
 *
 * APPROVED = contract signed = ESTO owes the merchant the money, so the
 * invoice is paid as far as the merchant's customer is concerned.
 * REJECTED / CANCELLED / DELETED close an initiated row as failed. A row that
 * was already paid and is later CANCELLED (the merchant cancelled the
 * contract) is only logged: reopening an invoice is the merchant's decision.
 */
export async function applyEstoStatus(paymentId: string, status: string, amount?: number | null): Promise<void> {
  if (!UUID_RE.test(paymentId)) return;

  if (status === 'APPROVED') {
    const updated = await query<PaidRow & { amount: string | null }>(
      `UPDATE merchant_payments SET status = 'paid'
        WHERE id = $1 AND provider = 'esto' AND status <> 'paid'
        RETURNING merchant_id, reference, payment_link_short_id, amount`,
      [paymentId]
    );
    if (!updated.length) return; // already applied, or not ours
    const row = updated[0];

    if (amount != null && row.amount != null && Math.abs(Number(row.amount) - Number(amount)) > 0.005) {
      // ESTO allows a merchant to modify an amount. Recorded loudly, never
      // "corrected" here - what the payer pays is ESTO's, what the invoice
      // says is the merchant's.
      console.warn('[esto] approved amount differs from ours', { paymentId, ours: row.amount, esto: amount });
    }

    if (row.payment_link_short_id) await countPaymentLinkUse(row.payment_link_short_id);

    const reference = (row.reference ?? '').trim();
    if (reference) {
      try {
        await query(
          `UPDATE merchant_invoices SET status = 'paid', paid_at = NOW(), paid_source = 'hexabee'
            WHERE merchant_id = $1 AND status = 'issued' AND LOWER(invoice_number) = LOWER($2)`,
          [row.merchant_id, reference]
        );
      } catch (err) {
        console.error('[esto] invoice-ledger match failed', String(err));
      }
    }
    console.log('[esto] payment approved', { paymentId });
    return;
  }

  if (status === 'REJECTED' || status === 'CANCELLED' || status === 'DELETED') {
    const updated = await query<{ id: string }>(
      `UPDATE merchant_payments SET status = 'failed'
        WHERE id = $1 AND provider = 'esto' AND status = 'initiated'
        RETURNING id`,
      [paymentId]
    );
    if (!updated.length && status === 'CANCELLED') {
      const paid = await queryOne<{ status: string }>(
        `SELECT status FROM merchant_payments WHERE id = $1 AND provider = 'esto'`,
        [paymentId]
      );
      if (paid?.status === 'paid') {
        console.warn('[esto] a PAID instalment payment was cancelled at ESTO - the merchant must reopen the invoice by hand', { paymentId });
      }
    }
  }
}

/** Same counter the Montonio webhook moves - see its comment. Best-effort. */
async function countPaymentLinkUse(shortId: string): Promise<void> {
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) return;
  try {
    await fetch(`${base}/api/plugin/payment-links/${encodeURIComponent(shortId)}/increment`, {
      method: 'POST',
      headers: { 'X-Internal-Token': token },
    });
  } catch (err) {
    console.error('[esto] payment link increment failed', String(err));
  }
}

/**
 * Ask ESTO directly where a payment stands, and apply it. Used by the receipt
 * when the payer is back and the callback has not arrived - ESTO's callback
 * is asynchronous, and "still confirming" forever would read as a failure.
 */
export async function refreshEstoPayment(paymentId: string): Promise<void> {
  const backendUrl = process.env.BACKEND_URL;
  if (!backendUrl || !UUID_RE.test(paymentId)) return;
  const row = await queryOne<{ provider_payment_id: string | null; esto_shop_id: string | null; esto_secret_key: string | null; business_country: string | null }>(
    `SELECT p.provider_payment_id, m.esto_shop_id, m.esto_secret_key, m.business_country
       FROM merchant_payments p JOIN merchants m ON m.id = p.merchant_id
      WHERE p.id = $1 AND p.provider = 'esto' AND p.status = 'initiated'`,
    [paymentId]
  );
  if (!row?.provider_payment_id || !row.esto_shop_id || !row.esto_secret_key) return;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.BACKEND_API_TOKEN) headers['X-Backend-Token'] = process.env.BACKEND_API_TOKEN;
  try {
    const res = await fetch(`${backendUrl}/esto-purchase-status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        shop_id: row.esto_shop_id,
        secret_key: row.esto_secret_key,
        purchase_id: row.provider_payment_id,
        country: row.business_country,
      }),
    });
    if (!res.ok) return;
    const data = await res.json();
    // ESTO's own record must name this payment, or it is not evidence about it.
    if (data?.merchant_reference !== paymentId || typeof data?.status !== 'string') return;
    await applyEstoStatus(paymentId, data.status, data.amount);
  } catch (err) {
    console.warn('[esto] status refresh failed', String(err));
  }
}
