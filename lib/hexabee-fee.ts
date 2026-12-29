/**
 * What HexaBee invoices a merchant for a Montonio payment, as the portal shows
 * it. The authority is hexabee-backend/app/hexabee_fee.py, which prices the
 * invoice itself; this must say the same thing.
 *
 * EUR 0.39 a payment. Montonio adds 21 % VAT to its own EUR 0.10 on a bank
 * payment, and a merchant who cannot reclaim it is charged EUR 0.369 by us, so
 * the two together stay EUR 0.49. Card payments carry no such VAT.
 *
 * Counted in tenths of a cent: 0.369 is not a whole number of cents, and
 * adding it up as a float is how a total ends a cent away from the invoice.
 */
const FULL = 390;
const REDUCED = 369;

export function montonioFeeEur(reduced: boolean | null | undefined): number {
  return (reduced ? REDUCED : FULL) / 1000;
}

/**
 * The sum as our invoices will say it: rounded once per month and price, half a
 * cent going to the merchant.
 */
export function montonioFeesTotal(rows: { created_at: string; reduced_fee?: boolean | null }[]): number {
  const groups = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.created_at.slice(0, 7)}|${r.reduced_fee ? 'r' : 'f'}`;
    groups.set(key, (groups.get(key) ?? 0) + (r.reduced_fee ? REDUCED : FULL));
  }
  let cents = 0;
  for (const tenths of groups.values()) cents += Math.ceil((tenths - 5) / 10);
  return cents / 100;
}

/**
 * Whether a `merchant_payments` row carries the reduced price. A month already
 * invoiced keeps the price it was invoiced at; the rest follow the merchant's
 * current setting. No stored lines means it was issued at the full price.
 */
export const REDUCED_FEE_SQL = `(provider = 'montonio_bank' AND COALESCE(
  (SELECT COALESCE(h.lines @> '[{"kind":"bank"}]'::jsonb, false) FROM hexabee_invoices h
    WHERE h.merchant_id::text = merchant_payments.merchant_id::text
      AND h.period = to_char(merchant_payments.created_at, 'YYYY-MM')),
  (SELECT m.absorb_montonio_vat FROM merchants m WHERE m.id::text = merchant_payments.merchant_id::text),
  false)) AS reduced_fee`;
