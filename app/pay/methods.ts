/**
 * The payment-method catalogue and the rules for which of it a payer sees.
 *
 * Shared by /pay/[slug] (invoice, POS and payment-link screens) and by
 * /pay-preview, which the Gmail extension sends payers to. Until 2026-09-11 the
 * preview kept its own copy and had drifted: it filtered nothing by the
 * merchant's toggles, knew no wallet row, and showed "Pay" with no total on a
 * rail that adds a flat fee. A payer reaching checkout from Gmail saw a
 * different - and wrong - set of choices from one reaching it by link.
 *
 * Displayed fees mirror calculateHexabeeFee in the payments backend (index.js):
 * iDEAL/bank transfer/Pay by Bank = 1% (min 50 minor units); BNPL
 * (Klarna/Afterpay/Billie) = 6.9% + 30 minor units; everything else
 * = 2% + 20 (GBP) / 2.9% + 25 (other).
 */

export type PayMethod = {
  id: string;
  name: string;
  icon: string;
  description: string;
  fee: string;
  type: 'stripe' | 'stripe_bank' | 'bank_soon' | 'montonio' | 'esto';
};

// ── The Baltic rail ──────────────────────────────────────────────────────────

/**
 * Every method carries the same fee, and that is the point: PSD2 Art 62(4) bans
 * payee charges on IFR cards and SEPA credit transfers alike, so a fee that
 * varied by method would be a prohibited surcharge. The amount is applied
 * server-side in /api/payment/montonio - this file only displays it, and must
 * display exactly what that route will charge.
 *
 * `fee_mode` decides the whole of it, not part of it (corrected 2026-09-24):
 *
 *   payer    → the payer is charged EUR 0.49 on top of the invoice.
 *   merchant → the payer is charged NOTHING; the invoice amount is the total.
 *
 * HexaBee's revenue does not depend on which one is set. It invoices the
 * merchant EUR 0.39 per payment monthly either way, and Montonio invoices them
 * its EUR 0.10 separately. In payer mode the merchant has already collected
 * both from the payer; in merchant mode they pay the EUR 0.49 themselves.
 *
 * This file only displays the number - /api/payment/montonio applies it - and
 * it must display exactly what that route will charge.
 */
export const PLATFORM_FEE_EUR = 0.39;
export const PROCESSING_FEE_EUR = 0.10;
/** The payer's total when the fee is theirs. Never split in the checkout. */
export const PAYER_FEE_EUR = PLATFORM_FEE_EUR + PROCESSING_FEE_EUR;

/**
 * What this rail adds to the payer's total. A payment link's own choice wins
 * over the merchant default; a link made before that choice existed has none,
 * and falls back to the merchant setting. Zero off the Montonio rail, and zero
 * whenever the merchant covers the fee.
 */
export function montonioFee(rail: string | null | undefined, ...feeModes: (string | null | undefined)[]): number {
  if (rail !== 'montonio') return 0;
  const mode = feeModes.find(m => m === 'merchant' || m === 'payer');
  return mode === 'payer' ? PAYER_FEE_EUR : 0;
}

/**
 * The counter fee, which is not always the invoice fee.
 *
 * A merchant may set an amount above which they absorb the EUR 0.49 rather than
 * the customer: 49 cents is visible on a small basket and noise on a large one.
 * It applies at the till and on the tap screen only - an invoice sent by email
 * follows `fee_mode` whatever it is worth.
 *
 * This mirrors the branch in `/api/payment/montonio` exactly, and must keep
 * doing so. That route decides what is actually charged; if this drifts, the
 * customer reads one total on the screen and is asked for another in their bank
 * app, which at a counter is the worst place to find out.
 *
 * Strictly greater than: a basket of exactly the threshold is still the payer's.
 */
export function montonioCounterFee(
  rail: string | null | undefined,
  feeMode: string | null | undefined,
  amount: number,
  payerMax: number | string | null | undefined
): number {
  if (rail !== 'montonio') return 0;
  if (payerMax !== null && payerMax !== undefined && payerMax !== '') {
    const threshold = Number(payerMax);
    if (Number.isFinite(threshold) && Number.isFinite(amount) && amount > threshold) return 0;
  }
  return feeMode === 'payer' ? PAYER_FEE_EUR : 0;
}

// The fee label here is what a payer sees when the fee is theirs. When the
// merchant covers it there is nothing to show, so every surface that renders
// these rows must blank the label - see montonioMethodFee().
export const MONTONIO_METHODS: PayMethod[] = [
  { id: 'montonio_bank', name: 'Bank payment', icon: '🏦', description: 'Pay directly from your bank account', fee: '€0.49', type: 'montonio' },
  { id: 'montonio_wallet', name: 'Apple Pay / Google Pay', icon: '📱', description: 'One tap, no card details to type', fee: '€0.49', type: 'montonio' },
  { id: 'montonio_card', name: 'Card', icon: '💳', description: 'Visa, Mastercard and more', fee: '€0.49', type: 'montonio' },
];

/** The per-method badge: '€0.49' when the payer pays it, empty when they do not. */
export function montonioMethodFee(...feeModes: (string | null | undefined)[]): string {
  const mode = feeModes.find(m => m === 'merchant' || m === 'payer');
  return mode === 'payer' ? '€0.49' : '';
}

/**
 * A wallet payment on this rail *is* a card payment - same Montonio method, same
 * card cost to the merchant. It is a separate row only because it saves the payer
 * typing card details, which is the friction that has cost real deals.
 *
 * `preferredMethod` decides which side of Montonio's page opens first. Their API
 * cannot hide the card form: both stay reachable whatever we send.
 */
export const MONTONIO_PREFERRED: Record<string, 'wallet' | 'card'> = {
  montonio_wallet: 'wallet',
  montonio_card: 'card',
};

export const MONTONIO_METHOD_MAP: Record<string, string> = {
  montonio_bank: 'paymentInitiation',
  montonio_card: 'cardPayments',
  montonio_wallet: 'cardPayments',
};

/**
 * Which Montonio methods this merchant offers.
 *
 * Neither id stored is not the same as both switched off - it means the merchant
 * has never opened the setting, so both are shown. Once they choose, the choice
 * is honoured: cards cost them Montonio's card rate while the bank cost hides
 * under the platform fee, so declining cards is a real decision, not a formality.
 */
export function montonioVisible(all: PayMethod[], enabled: string[]): PayMethod[] {
  const hasChoice = enabled.some(e => e === 'montonio_bank' || e === 'montonio_card');
  if (!hasChoice) return all;
  const cardsOn = enabled.includes('montonio_card');
  const chosen = all.filter(m =>
    m.id === 'montonio_wallet' ? cardsOn : enabled.includes(m.id)
  );
  return chosen.length ? chosen : all;
}

// ── The Stripe rail ──────────────────────────────────────────────────────────

export const GBP_METHODS: PayMethod[] = [
  { id: 'pay_by_bank', name: 'Pay By Bank', icon: '🏦', description: 'Instant bank transfer', fee: '1% (min £0.50)', type: 'stripe_bank' },
  { id: 'bacs', name: 'Bacs Direct Debit', icon: '🔁', description: 'UK direct debit', fee: '2% + £0.20', type: 'stripe_bank' },
  { id: 'card', name: 'Card', icon: '💳', description: 'Visa, Mastercard and more', fee: '2% + £0.20', type: 'stripe' },
  { id: 'google_pay', name: 'Google Pay', icon: '🔵', description: 'One-tap on Android & Chrome', fee: '2% + £0.20', type: 'stripe' },
  { id: 'apple_pay', name: 'Apple Pay', icon: '🍎', description: 'One-tap on Apple devices', fee: '2% + £0.20', type: 'stripe' },
  { id: 'klarna', name: 'Klarna', icon: '🛍️', description: 'Pay in 3 interest-free instalments', fee: '6.9% + £0.30', type: 'stripe' },
  { id: 'afterpay', name: 'Afterpay / Clearpay', icon: '📦', description: 'Pay in 4 instalments', fee: '6.9% + £0.30', type: 'stripe' },
  { id: 'bank_transfer', name: 'Bank Transfer', icon: '🏛️', description: 'Manual bank transfer', fee: '1% (min £0.50)', type: 'stripe_bank' },
];

export const EUR_METHODS: PayMethod[] = [
  { id: 'sepa', name: 'SEPA Direct Debit', icon: '🔁', description: 'EU direct debit', fee: '2.9% + €0.25', type: 'stripe_bank' },
  { id: 'bank_transfer', name: 'Bank Transfer', icon: '🏛️', description: 'Manual bank transfer', fee: '1% (min €0.50)', type: 'stripe_bank' },
  { id: 'card', name: 'Card', icon: '💳', description: 'Visa, Mastercard and more', fee: '2.9% + €0.25', type: 'stripe' },
  { id: 'google_pay', name: 'Google Pay', icon: '🔵', description: 'One-tap on Android & Chrome', fee: '2.9% + €0.25', type: 'stripe' },
  { id: 'apple_pay', name: 'Apple Pay', icon: '🍎', description: 'One-tap on Apple devices', fee: '2.9% + €0.25', type: 'stripe' },
  { id: 'ideal', name: 'iDEAL', icon: '🇳🇱', description: 'Netherlands instant bank payment', fee: '1% (min €0.50)', type: 'stripe_bank' },
  { id: 'klarna', name: 'Klarna', icon: '🛍️', description: 'Pay in 3 interest-free instalments', fee: '6.9% + €0.30', type: 'stripe' },
  { id: 'billie', name: 'Billie', icon: '🏢', description: 'B2B buy now pay later', fee: '6.9% + €0.30', type: 'stripe' },
];

export const OTHER_METHODS: PayMethod[] = [
  { id: 'card', name: 'Card', icon: '💳', description: 'Visa, Mastercard and more', fee: '2.9% + 0.25', type: 'stripe' },
  { id: 'google_pay', name: 'Google Pay', icon: '🔵', description: 'One-tap on Android & Chrome', fee: '2.9% + 0.25', type: 'stripe' },
  { id: 'apple_pay', name: 'Apple Pay', icon: '🍎', description: 'One-tap on Apple devices', fee: '2.9% + 0.25', type: 'stripe' },
  { id: 'bank_transfer', name: 'Bank Transfer', icon: '🏛️', description: 'Manual bank transfer', fee: '1% (min 0.50)', type: 'stripe_bank' },
];

/** What a merchant who has never opened the payment-methods page offers. */
export const DEFAULT_ENABLED = ['cards', 'apple_pay', 'google_pay', 'revolut_pay', 'bacs', 'bank_transfer', 'klarna', 'afterpay'];

export function methodsForCurrency(cur: string, rail?: string | null): PayMethod[] {
  if (rail === 'montonio') return MONTONIO_METHODS;
  const c = cur.toUpperCase();
  if (c === 'GBP') return GBP_METHODS;
  if (c === 'EUR') return EUR_METHODS;
  return OTHER_METHODS;
}

/**
 * The methods a payer may actually pick: the rail's catalogue for this
 * currency, cut down to what the merchant has switched on. One function so
 * every checkout surface answers the same way.
 */
export function visibleMethods(
  rail: string | null | undefined,
  currency: string,
  enabled: string[] | null | undefined
): PayMethod[] {
  const all = methodsForCurrency(currency, rail);
  const on = enabled ?? DEFAULT_ENABLED;
  if (rail === 'montonio') return montonioVisible(all, on);
  return all.filter(m =>
    on.some(e => e === m.id || (m.id === 'card' && (e === 'cards' || e === 'cartes_bancaires')))
  );
}

// ── ESTO - "Mokėti dalimis arba vėliau" ─────────────────────────────────────

/**
 * Offered beside either rail, on invoice and payment-link screens only (not
 * the till: a contract signed at a counter in ten minutes is not a sale this
 * was built for). `enabled_methods` from /api/pay/[slug] carries 'esto' only
 * when it can really be paid, so this asks nothing else.
 *
 * ⚠️ No fee badge and no gross-up, ever: the payer is charged the invoice
 * amount. The merchant covers the 0,49 EUR on this method, and it may not
 * travel inside the credit.
 */
/** What HexaBee invoices the merchant per paid ESTO payment (Gytis, 2026-12-08). */
export const ESTO_MERCHANT_FEE_EUR = 0.49;

export const ESTO_METHOD: PayMethod = {
  id: 'esto', name: 'Pay in instalments or later', icon: '🗓️',
  description: 'With ESTO: 3 equal instalments at no extra cost, or within 30 days - no extra fees if paid on time', fee: '', type: 'esto',
};

export function withEsto(methods: PayMethod[], currency: string, enabled: string[] | null | undefined): PayMethod[] {
  if (currency.toUpperCase() !== 'EUR' || !(enabled ?? []).includes('esto')) return methods;
  return [...methods, ESTO_METHOD];
}

// ── Fee gross-up (payer covers the HexaBee fee) ───────────────────────────────
// Mirrors the backend's calculateHexabeeFee (index.js):
//   ideal/bank_transfer/pay_by_bank → fee = max(round(gross * 1%), 50 minor units)
//   klarna/afterpay/billie (BNPL) → fee = round(gross * 6.9%) + 30
//   GBP                  → fee = round(gross * 2%) + 20
//   other currencies     → fee = round(gross * 2.9%) + 25
// Gross-up solves gross − fee(gross) = net (ceil, so the merchant never nets less).
export const PCT_MIN_METHODS = new Set(['ideal', 'bank_transfer', 'pay_by_bank']); // 1%, min 50 minor units
export const BNPL_METHODS = new Set(['klarna', 'afterpay', 'billie']); // 6.9% + 30

export function grossUpMinor(netMinor: number, currency: string, methodId: string): number {
  if (PCT_MIN_METHODS.has(methodId)) {
    // Below the 50-minor-unit floor the fee is effectively flat 50; above it,
    // solve gross − gross*1% = net.
    return Math.max(Math.ceil(netMinor / 0.99), netMinor + 50);
  }
  if (BNPL_METHODS.has(methodId)) {
    return Math.ceil((netMinor + 30) / (1 - 0.069));
  }
  if (currency.toUpperCase() === 'GBP') {
    return Math.ceil((netMinor + 20) / (1 - 0.02));
  }
  return Math.ceil((netMinor + 25) / (1 - 0.029));
}

export function grossUpAmountStr(amountStr: string, currency: string, methodId: string): string {
  const netMinor = Math.round(Number(amountStr) * 100);
  return (grossUpMinor(netMinor, currency, methodId) / 100).toFixed(2);
}
