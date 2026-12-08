import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { estoSchedulesFor } from '@/lib/esto';

type MerchantRow = {
  id: string;
  business_name: string;
  iban: string | null;
  sort_code: string | null;
  account_number: string | null;
  slug: string;
  enabled_methods: string[] | null;
  business_currency: string | null;
  fee_mode: string | null;
  pos_fee_payer_max: string | null;
  payment_rail: string | null;
  stripe_account_id: string | null;
  montonio_configured: boolean;
  use_invoice_payment_purpose: boolean | null;
  esto_configured?: boolean;
  esto_methods?: unknown;
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;

  const merchant = await queryOne<MerchantRow>(
    `SELECT id, business_name, iban, sort_code, account_number, slug, enabled_methods,
            business_currency, fee_mode, pos_fee_payer_max, payment_rail, stripe_account_id,
            use_invoice_payment_purpose,
            ((montonio_access_key IS NOT NULL AND montonio_secret_key IS NOT NULL) OR montonio_sandbox IS TRUE) AS montonio_configured
     FROM merchants WHERE slug = $1 AND is_active = true`,
    [slug.toLowerCase()]
  );

  // ESTO, read separately so a database without the columns yet (a split
  // deploy) costs only this method, never the pay page.
  let estoAvailable = false;
  if (merchant) {
    try {
      const e = await queryOne<{ ok: boolean; esto_methods: unknown }>(
        `SELECT (esto_shop_id IS NOT NULL AND esto_secret_key IS NOT NULL) AS ok, esto_methods
           FROM merchants WHERE id = $1`,
        [merchant.id]
      );
      estoAvailable =
        !!e?.ok &&
        Array.isArray(merchant.enabled_methods) &&
        merchant.enabled_methods.includes('esto') &&
        estoSchedulesFor(e.esto_methods).length > 0;
    } catch { /* columns not migrated yet */ }
  }

  if (!merchant) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Whether this merchant has ever BCC'd an invoice. A bare pay link opens the
  // payer inbox (find invoices by email) only when there is a ledger to search;
  // for a merchant who does not use BCC the inbox could only ever say "nothing
  // found", so they keep the plain amount/reference form.
  let usesLedger = false;
  try {
    usesLedger = !!(await queryOne<{ ok: number }>(
      `SELECT 1 AS ok FROM merchant_invoices WHERE merchant_id = $1 LIMIT 1`,
      [merchant.id]
    ));
  } catch { /* ledger table may not exist in a fresh environment */ }

  // The Stripe Connect account id is intentionally not exposed here -
  // /api/payment/stripe resolves it server-side from the merchant slug.
  // iban/sort_code/account_number stay: the pay page renders them for
  // manual bank transfer display.
  return NextResponse.json({
    business_name: merchant.business_name,
    iban: merchant.sort_code ? null : merchant.iban,
    sort_code: merchant.sort_code ?? null,
    account_number: merchant.account_number ?? null,
    slug: merchant.slug,
    // 'esto' only when it can really be paid: keys stored, switched on, and a
    // schedule we offer (ESTO 3 or Pay Later). /api/payment/esto applies the
    // same three conditions.
    enabled_methods: Array.isArray(merchant.enabled_methods)
      ? merchant.enabled_methods.filter(m => m !== 'esto' || estoAvailable)
      : merchant.enabled_methods,
    currency: merchant.business_currency ?? (merchant.sort_code ? 'GBP' : 'EUR'),
    fee_mode: merchant.fee_mode === 'payer' ? 'payer' : 'merchant',
    // Counter payments only: above this the merchant absorbs the fee. The till
    // needs it to quote a total that matches what /api/payment/montonio will
    // charge - a number on the till that the bank app then contradicts is the
    // worst possible place to be wrong.
    pos_fee_payer_max: merchant.pos_fee_payer_max === null ? null : Number(merchant.pos_fee_payer_max),
    // Which rail this merchant's payments take. The pay page needs it to decide
    // both which methods to offer and which endpoint to call - without it, a
    // merchant switched to Montonio in the admin would still check out through
    // Stripe and settle into the wrong account.
    payment_rail: merchant.payment_rail === 'montonio' ? 'montonio' : 'stripe',
    // A merchant part-way through onboarding has neither rail working yet. Saying
    // so beats rendering payment buttons that fail the moment they are pressed -
    // and the payer, who did nothing wrong, is the one who would see that failure.
    accepting_payments:
      merchant.payment_rail === 'montonio'
        ? merchant.montonio_configured
        : !!merchant.stripe_account_id,
    uses_ledger: usesLedger,
    // ⚠️ Whether this merchant's payments really carry the invoice's own
    // payment purpose. The pay page needs it for ONE thing: deciding whether
    // it may print "your bank will show X" for a purpose read off a dropped
    // PDF. Until 2026-11-02 the page had no way to ask, so it printed that
    // line for every merchant - including the ones whose payments carry the
    // reference instead, where the sentence was simply false. The ledger-sourced
    // purpose is gated in /api/pay/[slug]/invoice-lookup instead, because that
    // route reads the column and can apply the condition itself.
    uses_invoice_purpose: merchant.use_invoice_payment_purpose === true,
  });
}
