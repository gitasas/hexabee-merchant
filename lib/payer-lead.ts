/**
 * "Do you issue invoices too?" on the receipt page (2026-12-29).
 *
 * The page is public - anyone holding the URL can open it - so the browser is
 * only ever given a MASKED address. The full one stays on the server and is
 * read again when the payer presses the button.
 */
import { queryOne } from './db';
import { maskEmail } from './mask-email';

export type LeadPayment = {
  status: string;
  email: string | null;
  slug: string | null;
  business_name: string | null;
};

/** The payment and the address its payer is known by. */
export async function leadPayment(paymentId: string): Promise<LeadPayment | null> {
  return queryOne<LeadPayment>(
    `SELECT p.status, m.slug, m.business_name,
            COALESCE(
              NULLIF(TRIM(p.buyer_email), ''),
              (SELECT NULLIF(TRIM(i.payer_email), '') FROM merchant_invoices i WHERE i.id = p.covered_invoice_ids[1]),
              (SELECT NULLIF(TRIM(i.payer_email), '') FROM merchant_invoices i
                WHERE i.merchant_id = p.merchant_id AND LOWER(i.invoice_number) = LOWER(p.reference) LIMIT 1)
            ) AS email
       FROM merchant_payments p JOIN merchants m ON m.id = p.merchant_id
      WHERE p.id = $1`,
    [paymentId]
  );
}

/** What the receipt page may know. Null: do not ask. */
export async function leadForReceipt(paymentId: string): Promise<{ email: string | null; asked: boolean } | null> {
  const p = await leadPayment(paymentId);
  if (!p || p.status !== 'paid') return null;
  const row = await queryOne<{ id: string }>('SELECT id FROM payer_leads WHERE payment_id = $1', [paymentId]);
  return { email: p.email ? maskEmail(p.email) : null, asked: !!row };
}
