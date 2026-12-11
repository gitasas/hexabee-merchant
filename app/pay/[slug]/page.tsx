'use client';

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PayLangProvider, usePayLang, PayLangToggle } from '../i18n';
import PayerInbox from '../PayerInbox';
import { isPayable, isSettledToNothing } from '@/lib/invoice-amount';
import { PHONE_COUNTRIES, checkBuyerEmail, composePhone } from '@/lib/buyer-contact';
import {
  MONTONIO_METHODS,
  MONTONIO_PREFERRED,
  MONTONIO_METHOD_MAP,
  montonioVisible,
  montonioFee,
  montonioCounterFee,
  grossUpMinor,
  grossUpAmountStr,
  visibleMethods as visibleMethodsFor,
  withEsto,
} from '../methods';

type Merchant = { business_name: string; iban?: string | null; sort_code?: string | null; account_number?: string | null; slug: string; enabled_methods?: string[] | null; currency?: string | null; fee_mode?: string | null; pos_fee_payer_max?: number | null; payment_rail?: string | null; accepting_payments?: boolean; uses_ledger?: boolean; uses_invoice_purpose?: boolean };
type ParsedPdf = { success?: boolean; amount?: string | null; currency?: string | null; reference?: string | null; iban?: string | null; invoice_number?: string | null };
type Payload = { parsedPdf?: ParsedPdf; email?: string; admin_invoice_id?: string };

// Payment link data - fetched when ?pl=xxx is in the URL
type PayLinkData = {
  short_id: string;
  amount_minor: number | null;   // null = open amount, payer enters
  currency: string;              // always resolved, never null
  reference: string | null;
  merchant_slug: string;
  merchant_name: string;
  fee_mode?: string | null;      // 'merchant' | 'payer' | null on older links
  allow_quantity?: boolean;      // tickets: several at the fixed price
  ask_buyer?: boolean;           // ask who is paying: name and email
  max_per_order?: number | null;
  remaining?: number | null;     // seats left, when the link has a limit
  event_starts_at?: string | null;
  event_venue?: string | null;
  has_image?: boolean;
};

const EUR = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' });

// Deliberately wider than the currencies a merchant can choose: this only decides
// how a number is drawn, and the resolved currency can come from a payer's own
// PDF. An unknown code falls back to the code itself, which is still readable.
const CURRENCY_SYMBOLS: Record<string, string> = {
  GBP: '£', EUR: '€', USD: '$', PLN: 'zł', SEK: 'kr', DKK: 'kr', NOK: 'kr', CHF: 'CHF',
};

/**
 * One place that knows which rail a payment goes down.
 *
 * Without this the pay page would always call Stripe, and a merchant switched to
 * Montonio in the admin would keep settling into the wrong account with nothing
 * on screen to suggest it.
 */
async function createPaymentSession(opts: {
  rail?: string | null;
  slug: string;
  methodId: string;
  amount: string;
  currency: string;
  reference: string | null;
  email: string;
  purposeFromPdf?: string | null;
  paymentLinkShortId?: string | null;
  adminInvoiceId?: string | null;
  quantity?: number;
  buyerName?: string;
  buyerEmail?: string;
  buyerPhone?: string;
}) {
  // ESTO before the rail: it is the same call whichever rail the merchant is
  // on, and it never carries a fee.
  if (opts.methodId === 'esto') {
    return fetch('/api/payment/esto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantSlug: opts.slug,
        amount: opts.amount,
        reference: opts.reference,
        ...(opts.paymentLinkShortId ? { payment_link_short_id: opts.paymentLinkShortId } : {}),
      }),
    });
  }

  if (opts.rail === 'montonio') {
    return fetch('/api/payment/montonio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantSlug: opts.slug,
        amount: opts.amount,
        currency: 'EUR',
        reference: opts.reference,
        method: MONTONIO_METHOD_MAP[opts.methodId] ?? 'paymentInitiation',
        preferred_method: MONTONIO_PREFERRED[opts.methodId],
        preferred_country: 'LT',
        locale: typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'lt',
        // Read off the PDF the payer dropped themselves. A dropped invoice
        // never reaches the ledger, so without this the purpose is lost on that
        // path. The route prefers the ledger when it has a row, ignores this
        // entirely unless the merchant has the setting on, and the reference
        // beside it already comes from the same place - so this is trusted no
        // further than what is already trusted.
        ...(opts.purposeFromPdf ? { payment_purpose: opts.purposeFromPdf } : {}),
        // Not a hint the browser is trusted on: the route re-reads the link to
        // decide who covers the flat fee, and this only names which link.
        ...(opts.paymentLinkShortId ? { payment_link_short_id: opts.paymentLinkShortId } : {}),
        // Tickets. The route multiplies the link's own price; these only say
        // how many and for whom.
        ...(opts.quantity ? { quantity: opts.quantity, buyer_name: opts.buyerName ?? '', buyer_email: opts.buyerEmail ?? '', buyer_phone: opts.buyerPhone ?? '' } : {}),
        // A link that asks who is paying: name and email only, no quantity.
        ...(!opts.quantity && opts.buyerName ? { buyer_name: opts.buyerName, buyer_email: opts.buyerEmail ?? '' } : {}),
      }),
    });
  }

  return fetch('/api/payment/stripe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: opts.amount,
      currency: opts.currency,
      reference: opts.reference,
      email: opts.email,
      admin_invoice_id: opts.adminInvoiceId ?? null,
      merchantSlug: opts.slug,
      payment_method_type: opts.methodId,
      ...(opts.paymentLinkShortId ? { payment_link_short_id: opts.paymentLinkShortId } : {}),
    }),
  });
}

// ── POS / QR mode screen - the till ──────────────────────────────────────────
//
// POS v2 ("we have a terminal", 2026-09-23). The counter enters the amount and
// shows it to the customer, who taps a static NFC sticker or scans the QR and
// pays from their own bank app. The till then settles itself off the webhook.
//
// What this replaced: the same screen used to redirect *this* device to the
// checkout, which works for a Stripe card on a tablet and not at all on the
// Montonio rail, where the payer must authenticate in their own banking app.
// Handing the customer the merchant's phone was never a checkout.
function PosScreen({ merchant, slug }: { merchant: Merchant; slug: string }) {
  const { t } = usePayLang();
  const currency = merchant.currency ?? (merchant.sort_code ? 'GBP' : 'EUR');
  const currencySymbol = CURRENCY_SYMBOLS[currency] ?? currency;

  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The live request: null while the till is still typing.
  const [request, setRequest] = useState<{ id: string; total: number; amount: number } | null>(null);
  const [status, setStatus] = useState<'open' | 'claimed' | 'paid' | 'expired' | 'superseded'>('open');
  const [paidAmount, setPaidAmount] = useState<number | null>(null);
  const [qr, setQr] = useState<string | null>(null);

  const payerCoversFee = merchant.fee_mode === 'payer';
  const isMontonio = merchant.payment_rail === 'montonio';
  const netMinorEntered = Math.round(Number(amount.trim().replace(',', '.')) * 100);
  // Recomputed as the till types, because above the merchant's threshold the
  // fee disappears - quoting it from the merchant row alone would show 0.49 on
  // a basket that will not be charged it.
  const posFlatFee = montonioCounterFee(
    merchant.payment_rail,
    merchant.fee_mode,
    netMinorEntered / 100,
    merchant.pos_fee_payer_max
  );
  // The Baltic rail adds a flat fee, not a percentage - grossing up at the card
  // tier here quoted the till a total the payment would never charge.
  const posGrossMinor = Number.isFinite(netMinorEntered) && netMinorEntered > 0
    ? (isMontonio
        ? (posFlatFee > 0 ? netMinorEntered + Math.round(posFlatFee * 100) : null)
        : (payerCoversFee ? grossUpMinor(netMinorEntered, currency, 'card') : null))
    : null;

  const tapUrl = typeof window !== 'undefined' ? `${window.location.origin}/tap/${slug}` : '';

  // The QR is of the *static* tap URL, not of this request - the same code a
  // printed sticker carries, so what the customer scans on screen and what they
  // tap on the counter are the same thing.
  useEffect(() => {
    if (!request || !tapUrl) return;
    QRCode.toDataURL(tapUrl, { width: 420, margin: 1, errorCorrectionLevel: 'M' })
      .then(setQr)
      .catch(() => setQr(null));
  }, [request, tapUrl]);

  // Poll until it is paid. Two seconds is fast enough that the cashier sees the
  // confirmation while the customer is still putting their phone away.
  useEffect(() => {
    if (!request || status === 'paid') return;
    const id = setInterval(async () => {
      try {
        const res = await fetch(`/api/pos/request?id=${request.id}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        setStatus(data.status);
        if (data.paid_amount !== null && data.paid_amount !== undefined) setPaidAmount(data.paid_amount);
      } catch {
        // A dropped poll is not worth showing at a counter; the next one is 2s away.
      }
    }, 2000);
    return () => clearInterval(id);
  }, [request, status]);

  async function showToCustomer() {
    const amt = amount.trim().replace(',', '.');
    if (!amt || Number(amt) <= 0) { setError(t.pos.invalidAmount); return; }
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/pos/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, amount: amt, reference: reference.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok || !data.id) { setError(data.error || t.pos.requestFailed); return; }
      setRequest({ id: data.id, total: data.total, amount: data.amount });
      setStatus('open');
      setPaidAmount(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.networkError);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setRequest(null);
    setQr(null);
    setAmount('');
    setReference('');
    setStatus('open');
    setPaidAmount(null);
    setError(null);
  }

  const money = (v: number) => `${currencySymbol}${v.toFixed(2)}`;

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: '24px 16px' }}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: '36px 32px', maxWidth: 420, width: '100%', boxSizing: 'border-box', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' }}>
        <PayLangToggle />
        <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />
        <h2 style={{ textAlign: 'center', fontSize: 18, fontWeight: 800, margin: '0 0 4px' }}>{merchant.business_name}</h2>
        <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: '0 0 24px' }}>{t.pos.title}</p>

        {status === 'paid' ? (
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 56, lineHeight: 1, margin: '0 0 10px' }}>✅</div>
            <p style={{ fontSize: 22, fontWeight: 800, margin: '0 0 4px' }}>{t.pos.paid}</p>
            <p style={{ fontSize: 15, color: 'var(--muted)', margin: '0 0 24px' }}>
              {t.pos.paidAmount(money(paidAmount ?? request?.total ?? 0))}
            </p>
            <button
              onClick={reset}
              style={{ width: '100%', padding: 14, borderRadius: 12, border: 'none', background: 'var(--brand)', color: '#111', fontWeight: 800, fontSize: 16, cursor: 'pointer' }}
            >
              {t.pos.newPayment}
            </button>
          </div>
        ) : request ? (
          <div style={{ textAlign: 'center' }}>
            <p style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-0.03em', margin: '0 0 2px' }}>
              {money(request.total)}
            </p>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '0 0 16px' }}>
              {t.pos.customerTotal(money(request.total))}
            </p>

            {qr && (
              <img
                src={qr}
                alt="QR"
                style={{ width: 200, height: 200, display: 'block', margin: '0 auto 14px', borderRadius: 12, border: '1px solid var(--border)' }}
              />
            )}

            <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 18px' }}>{t.pos.tapInstruction}</p>

            <p style={{ fontSize: 13, fontWeight: 700, margin: '0 0 18px' }}>
              {status === 'expired' ? t.pos.expired : `⏳ ${t.pos.waiting}…`}
            </p>

            <button
              onClick={reset}
              style={{ width: '100%', padding: 12, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
            >
              {t.pos.cancel}
            </button>
          </div>
        ) : (
          <>
            {/* Amount with static currency prefix */}
            <div style={{ position: 'relative', marginBottom: 12 }}>
              <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 32, fontWeight: 800, color: 'var(--muted)', pointerEvents: 'none', userSelect: 'none' }}>
                {currencySymbol}
              </span>
              <input
                style={{ width: '100%', textAlign: 'right', fontSize: 32, fontWeight: 800, letterSpacing: '-0.03em', padding: '12px 16px 12px 44px', borderRadius: 12, border: '2px solid var(--border)', outline: 'none', background: 'var(--bg)', color: 'var(--text)', boxSizing: 'border-box' }}
                type="number"
                placeholder="0.00"
                min="0.01"
                step="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                autoFocus
              />
            </div>

            {posGrossMinor !== null && (
              <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--muted)', margin: '0 0 12px' }}>
                {t.pos.customerPays(`${currencySymbol}${(posGrossMinor / 100).toFixed(2)}`)}
              </p>
            )}

            <input
              style={{ width: '100%', padding: '11px 14px', borderRadius: 12, border: '1px solid var(--border)', fontSize: 14, background: 'var(--bg)', color: 'var(--text)', marginBottom: 20, boxSizing: 'border-box' }}
              type="text"
              placeholder={t.pos.referencePlaceholder}
              value={reference}
              onChange={e => setReference(e.target.value)}
            />

            {error && <p style={{ color: '#dc2626', fontSize: 13, marginBottom: 12, textAlign: 'center' }}>{error}</p>}

            <button
              style={{ width: '100%', padding: 14, borderRadius: 12, border: 'none', background: busy ? 'var(--border)' : 'var(--brand)', color: '#111', fontWeight: 800, fontSize: 16, cursor: busy ? 'not-allowed' : 'pointer' }}
              onClick={showToCustomer}
              disabled={busy}
            >
              {busy ? t.loading : `📲  ${t.pos.showToCustomer}`}
            </button>
          </>
        )}
      </div>
    </main>
  );
}

// ── Payment Link checkout screen ──────────────────────────────────────────────
/** "Saturday, 20 December 2026, 18:00" in the payer's language and time zone. */
function formatEventDate(iso: string, lang: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString(lang === 'lt' ? 'lt-LT' : 'en-GB', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function PayLinkScreen({ payLink, merchant, slug }: { payLink: PayLinkData; merchant: Merchant; slug: string }) {
  const { t, lang } = usePayLang();
  const currencySymbol = CURRENCY_SYMBOLS[payLink.currency] ?? payLink.currency;

  const isOpenAmount = payLink.amount_minor === null;
  const fixedAmountFormatted = isOpenAmount
    ? null
    : new Intl.NumberFormat('en-EU', { style: 'currency', currency: payLink.currency })
        .format(payLink.amount_minor! / 100);

  const [manualAmount, setManualAmount] = useState('');
  // Reference: editable only when link has no pre-set reference
  const [manualReference, setManualReference] = useState('');
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Tickets (2026-12-10): a fixed-price link on the Montonio rail may sell
  // several in one payment. Only there, because only /api/payment/montonio
  // multiplies the price server-side; elsewhere the link stays one per payment.
  const sellsTickets = !!payLink.allow_quantity && !isOpenAmount && merchant.payment_rail === 'montonio';
  const maxTickets = Math.max(1, Math.min(
    payLink.max_per_order ?? 10,
    payLink.remaining ?? Number.POSITIVE_INFINITY,
  ));
  const [quantity, setQuantity] = useState(1);
  const [buyerName, setBuyerName] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [phoneCountry, setPhoneCountry] = useState('+370');
  // A link that asks who is paying (2026-12-11): name and email, no phone.
  // Montonio rail only, because only that route checks and stores them.
  const asksBuyer = !!payLink.ask_buyer && !sellsTickets && merchant.payment_rail === 'montonio';

  // Remembered on THIS device after a ticket purchase, so a returning buyer
  // finds the form filled. Never looked up by email on the server: this page
  // is public, and that lookup would hand anyone a stranger's name and phone.
  useEffect(() => {
    if (!sellsTickets && !asksBuyer) return;
    try {
      const saved = JSON.parse(localStorage.getItem('hb_ticket_buyer') || 'null');
      if (saved && typeof saved === 'object') {
        if (typeof saved.name === 'string') setBuyerName(n => n || saved.name);
        if (typeof saved.email === 'string') setBuyerEmail(v => v || saved.email);
        if (typeof saved.country === 'string') setPhoneCountry(saved.country);
        if (typeof saved.phone === 'string') setBuyerPhone(v => v || saved.phone);
      }
    } catch { /* storage unavailable - the form simply starts empty */ }
  }, [sellsTickets, asksBuyer]);

  const effectiveAmount = isOpenAmount
    ? (manualAmount.trim().replace(',', '.') || null)
    : String((payLink.amount_minor! * (sellsTickets ? quantity : 1)) / 100);
  // readonly-if-set: reference field is read-only when the link specifies a reference
  const effectiveReference = payLink.reference ?? (manualReference.trim() || null);

  // The link's own choice, made at creation, ahead of the merchant default -
  // and zero on the Stripe rail, which has no flat fee.
  const flatFee = montonioFee(merchant.payment_rail, payLink.fee_mode, merchant.fee_mode);

  // No ESTO on a ticket link: the ESTO route does not multiply the price.
  // Nor on a link that asks who is paying: the ESTO route does not record it.
  const visibleMethods = sellsTickets || asksBuyer
    ? visibleMethodsFor(merchant.payment_rail, payLink.currency, merchant.enabled_methods)
    : withEsto(
        visibleMethodsFor(merchant.payment_rail, payLink.currency, merchant.enabled_methods),
        payLink.currency,
        merchant.enabled_methods
      );

  /**
   * A fixed-amount link already has the fee inside its amount, baked in when the
   * link was made. An open-amount link cannot: there was no number to gross up
   * yet. So the gross-up happens here, once the payer has typed one - and by then
   * the method is known too, which makes it more accurate than the standard tier
   * a fixed link has to assume.
   *
   * Not on the Montonio rail: there the fee is flat and added server-side, for
   * fixed and open amounts alike, so the plain amount always goes out.
   */
  function amountToCharge(methodId: string): string | null {
    if (!effectiveAmount) return null;
    if (methodId === 'esto') return effectiveAmount;
    if (merchant.payment_rail === 'montonio') return effectiveAmount;
    if (!isOpenAmount) return effectiveAmount;
    if (payLink.fee_mode !== 'payer') return effectiveAmount;
    return grossUpAmountStr(effectiveAmount, payLink.currency, methodId);
  }

  /** What the payer's total will be, once this rail's flat fee is added. */
  function totalWithFlatFee(): string {
    return EUR.format(Number(effectiveAmount) + flatFee);
  }

  async function handlePay(methodId: string) {
    if (!effectiveAmount) return;
    if (sellsTickets && buyerName.trim().length < 2) { setError(t.checkout.buyerNameMissing); return; }
    // Same rules as the route (lib/buyer-contact.ts), so the payer hears it
    // before the bank does.
    let phoneFull = '';
    if (sellsTickets) {
      const em = checkBuyerEmail(buyerEmail);
      if (!em.ok) { setError(em.error === 'email_disposable' ? t.checkout.buyerEmailDisposable : t.checkout.buyerEmailMissing); return; }
      const ph = composePhone(phoneCountry, buyerPhone);
      if (!ph.ok) { setError(ph.error === 'phone_local_prefix' ? t.checkout.buyerPhoneLocalPrefix : t.checkout.buyerPhoneMissing); return; }
      phoneFull = ph.value;
      try {
        localStorage.setItem('hb_ticket_buyer', JSON.stringify({
          name: buyerName.trim(), email: em.value, country: phoneCountry, phone: buyerPhone.trim(),
        }));
      } catch { /* not worth an error */ }
    }
    if (asksBuyer) {
      if (buyerName.trim().length < 2) { setError(t.checkout.payerNameMissing); return; }
      const em = checkBuyerEmail(buyerEmail);
      if (!em.ok) { setError(em.error === 'email_disposable' ? t.checkout.buyerEmailDisposable : t.checkout.buyerEmailMissing); return; }
      try {
        const prev = JSON.parse(localStorage.getItem('hb_ticket_buyer') || 'null') || {};
        localStorage.setItem('hb_ticket_buyer', JSON.stringify({ ...prev, name: buyerName.trim(), email: em.value }));
      } catch { /* not worth an error */ }
    }
    setError(null);
    setLoading(methodId);
    try {
      const res = await createPaymentSession({
        rail: merchant.payment_rail,
        slug,
        methodId,
        amount: amountToCharge(methodId) ?? effectiveAmount,
        currency: payLink.currency,
        reference: effectiveReference,
        email: 'payer@hexabee.com',
        paymentLinkShortId: payLink.short_id,  // for webhook → increment
        ...(sellsTickets ? { quantity, buyerName: buyerName.trim(), buyerEmail: buyerEmail.trim(), buyerPhone: phoneFull } : {}),
        ...(asksBuyer ? { buyerName: buyerName.trim(), buyerEmail: buyerEmail.trim() } : {}),
      });
      const data = await res.json();
      if (!res.ok || !data.payment_url) {
        setError(
          data.error === 'not_enough_left' ? t.checkout.notEnoughLeft(Number(data.remaining) || 0)
          : data.error === 'buyer_name_required' ? (asksBuyer ? t.checkout.payerNameMissing : t.checkout.buyerNameMissing)
          : data.error === 'buyer_email_required' ? t.checkout.buyerEmailMissing
          : data.error === 'buyer_phone_required' ? t.checkout.buyerPhoneMissing
          : data.error === 'buyer_phone_local_prefix' ? t.checkout.buyerPhoneLocalPrefix
          : data.error === 'buyer_email_disposable' ? t.checkout.buyerEmailDisposable
          : data.error === 'link_unavailable' ? t.checkout.linkClosed
          : t.sessionError
        );
        return;
      }
      window.location.href = data.payment_url;
    } catch (err) {
      setError(err instanceof Error ? err.message : t.networkError);
    } finally {
      setLoading(null);
    }
  }

  return (
    <main style={{ ...s.page, minHeight: '100vh', height: 'auto' }}>
      <div style={s.card}>
        <PayLangToggle />
        <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />

        {/* The event a ticket link sells: picture, name, when and where. */}
        {sellsTickets && (payLink.has_image || payLink.event_starts_at || payLink.event_venue) && (
          <div style={{ margin: '0 0 16px', textAlign: 'center' }}>
            {payLink.has_image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/pay/payment-link/${encodeURIComponent(payLink.short_id)}/image`} alt={payLink.reference ?? ''}
                style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 12, display: 'block', marginBottom: 12 }} />
            )}
            {payLink.reference && <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>{payLink.reference}</div>}
            {payLink.event_starts_at && (
              <div style={{ fontSize: 14, color: 'var(--muted)', marginTop: 4 }}>
                {formatEventDate(payLink.event_starts_at, lang)}
              </div>
            )}
            {payLink.event_venue && <div style={{ fontSize: 14, color: 'var(--muted)', marginTop: 2 }}>{payLink.event_venue}</div>}
          </div>
        )}
        <p style={s.subtitle}>{t.checkout.payment}</p>

        {/* Amount - fixed or open */}
        {isOpenAmount ? (
          <div style={{ margin: '16px 0 20px', position: 'relative' }}>
            <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 32, fontWeight: 800, color: 'var(--muted)', pointerEvents: 'none' }}>
              {currencySymbol}
            </span>
            <input
              style={{ ...s.amountInput, textAlign: 'right', paddingLeft: 44 }}
              type="number" placeholder="0.00" min="0.01" step="0.01"
              value={manualAmount} onChange={e => setManualAmount(e.target.value)} autoFocus
            />
          </div>
        ) : (
          <div style={s.amountBlock}>
            {sellsTickets
              ? new Intl.NumberFormat('en-EU', { style: 'currency', currency: payLink.currency }).format(Number(effectiveAmount))
              : fixedAmountFormatted}
          </div>
        )}

        {sellsTickets && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '0 0 18px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.ticketsLabel}</span>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {t.checkout.perTicket(fixedAmountFormatted ?? '')}
                  {payLink.remaining != null ? ` · ${t.checkout.seatsLeft(payLink.remaining)}` : ''}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" aria-label="-" disabled={quantity <= 1}
                  onClick={() => setQuantity(q => Math.max(1, q - 1))}
                  style={{ width: 40, height: 40, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 20, cursor: quantity <= 1 ? 'not-allowed' : 'pointer', opacity: quantity <= 1 ? 0.4 : 1 }}>−</button>
                <span style={{ minWidth: 28, textAlign: 'center', fontSize: 20, fontWeight: 700 }}>{quantity}</span>
                <button type="button" aria-label="+" disabled={quantity >= maxTickets}
                  onClick={() => setQuantity(q => Math.min(maxTickets, q + 1))}
                  style={{ width: 40, height: 40, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 20, cursor: quantity >= maxTickets ? 'not-allowed' : 'pointer', opacity: quantity >= maxTickets ? 0.4 : 1 }}>+</button>
              </div>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.buyerName}</span>
              <input
                style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                type="text" autoComplete="name" maxLength={120}
                value={buyerName} onChange={e => setBuyerName(e.target.value)}
              />
              <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>{t.checkout.buyerNameHint}</span>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.buyerEmail}</span>
              <input
                style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                type="email" autoComplete="email" maxLength={320}
                value={buyerEmail} onChange={e => setBuyerEmail(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.buyerPhone}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  aria-label={t.checkout.phoneCountry}
                  style={{ padding: '10px 6px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                  value={phoneCountry} onChange={e => setPhoneCountry(e.target.value)}
                >
                  {PHONE_COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
                </select>
                <input
                  style={{ flex: 1, minWidth: 0, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                  type="tel" autoComplete="tel-national" maxLength={40} placeholder="612 34567"
                  value={buyerPhone} onChange={e => setBuyerPhone(e.target.value)}
                />
              </div>
              <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>{t.checkout.buyerPhoneHint}</span>
            </label>
          </div>
        )}

        {asksBuyer && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '0 0 18px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.payerName}</span>
              <input
                style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                type="text" autoComplete="name" maxLength={120}
                value={buyerName} onChange={e => setBuyerName(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t.checkout.buyerEmail}</span>
              <input
                style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 15, background: 'var(--surface)', color: 'var(--text)' }}
                type="email" autoComplete="email" maxLength={320}
                value={buyerEmail} onChange={e => setBuyerEmail(e.target.value)}
              />
              <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>{t.checkout.payerHint(payLink.merchant_name)}</span>
            </label>
          </div>
        )}

        {/* Details */}
        <div style={s.details}>
          <Row label={t.checkout.payTo} value={payLink.merchant_name} />
          {payLink.reference ? (
            // Link has a pre-set reference - show read-only
            <Row label={t.checkout.reference} value={payLink.reference} />
          ) : (
            // Link has no reference - payer may optionally enter one
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--muted)', fontSize: 14 }}>{t.checkout.reference} <span style={{ fontSize: 12 }}>{t.checkout.optional}</span></span>
              <input
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 14, background: 'var(--surface)', color: 'var(--text)' }}
                type="text"
                placeholder={t.checkout.linkReferencePlaceholder}
                value={manualReference}
                onChange={e => setManualReference(e.target.value)}
              />
            </div>
          )}
        </div>

        {error && <p style={s.errorText}>{error}</p>}
        <p style={s.howToPay}>{t.checkout.howToPay}</p>
        {(flatFee > 0 || (isOpenAmount && payLink.fee_mode === 'payer')) && effectiveAmount && (
          <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--muted)', margin: '-4px 0 10px' }}>
            {t.checkout.feeIncluded}
          </p>
        )}
        <div style={s.methodList}>
          {visibleMethods.map(method => (
            <div key={method.id} style={s.methodCard}>
              <div style={s.methodInfo}>
                <span style={s.methodName}>{t.methodNames[method.id] ?? method.name}</span>
                <span style={s.methodDesc}>{t.methodDescs[method.id] ?? method.description}</span>
              </div>
              {method.type === 'stripe' || method.type === 'stripe_bank' || method.type === 'montonio' || method.type === 'esto' ? (
                <button
                  style={{ ...s.payBtn, opacity: (!!loading || !effectiveAmount) ? 0.6 : 1, cursor: (!!loading || !effectiveAmount) ? 'not-allowed' : 'pointer' }}
                  onClick={() => handlePay(method.id)}
                  disabled={!!loading || !effectiveAmount}
                >
                  {loading === method.id
                    ? t.redirecting
                    : method.type === 'esto' && effectiveAmount
                      // The invoice amount, never a fee: the merchant covers it here.
                      ? t.checkout.payAmount(
                          new Intl.NumberFormat('en-GB', { style: 'currency', currency: payLink.currency }).format(Number(effectiveAmount))
                        )
                    : (() => {
                        // Show the real total whenever it differs from what the
                        // payer typed. Charging more than the number on screen,
                        // without saying so, is the one thing a checkout must
                        // never do.
                        if (flatFee > 0 && effectiveAmount) {
                          return t.checkout.payAmount(totalWithFlatFee());
                        }
                        const charge = amountToCharge(method.id);
                        if (charge && charge !== effectiveAmount) {
                          return t.checkout.payAmount(
                            new Intl.NumberFormat('en-GB', { style: 'currency', currency: payLink.currency })
                              .format(Number(charge))
                          );
                        }
                        return t.checkout.pay;
                      })()}
                </button>
              ) : (
                <span style={s.soonBadge}>{t.checkout.soon}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
function PaySlugContent() {
  const { slug } = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const { t } = usePayLang();
  const [merchant, setMerchant] = useState<Merchant | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualAmount, setManualAmount] = useState('');
  const [manualReference, setManualReference] = useState('');
  // A link with nothing after the slug opens the payer inbox (invoices found by
  // the email they were sent to) when the merchant uses the BCC ledger. The
  // manual amount/reference form stays one click away.
  const [showManual, setShowManual] = useState(false);
  // What the dropped invoice told the payer to write in the payment purpose
  // ("Už Rytį Černiauską"). A dropped PDF never reaches the ledger, so without
  // this the purpose is simply lost on that path, and the payer's bank would
  // show the invoice number their school does not reconcile against.
  const [purposeFromPdf, setPurposeFromPdf] = useState<string | null>(null);
  // The same line read off the invoice the merchant sent us, found by the
  // reference in the link. It wins over a dropped PDF's, exactly as it does on
  // the server: /api/payment/montonio reads the ledger last and lets it
  // override. The two must agree, or the page promises one thing and the bank
  // shows another (2026-10-05). Already gated by the lookup, which reads
  // `use_invoice_payment_purpose` itself - see the warning at the top of that
  // route for why it is served from a public endpoint at all.
  const [purposeFromLedger, setPurposeFromLedger] = useState<string | null>(null);

  // BCC invoice-ledger lookup: note shown under the reference field
  const [invoiceNote, setInvoiceNote] = useState<{ kind: 'found' | 'paid' | 'settled'; number: string } | null>(null);
  const [nothingToPay, setNothingToPay] = useState(false);
  // ⚠️ The ledger says this invoice is settled, so there is nothing to pay and
  // the payment buttons come away (2026-11-02). Until then a paid invoice got
  // an amber "double-check before paying again" and kept every button, which
  // is a double payment waiting to happen - and it stopped being hypothetical
  // the moment an invoice could be opened by TWO addresses: one parent pays,
  // the other follows the same link and pays again. Kept separate from
  // `nothingToPay`, which is a different fact (the invoice itself settles to
  // zero or a credit) and says a different thing.
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  // Currency of the BCC-ingested invoice matched by reference - lets one
  // merchant invoice in several currencies (e.g. GBP UK clients + EUR Baltic
  // clients) with the right methods and fees per invoice.
  const [ledgerCurrency, setLedgerCurrency] = useState<string | null>(null);

  // Invoice PDF dropped/uploaded by the payer (no-extension flow)
  const [dropped, setDropped] = useState<ParsedPdf | null>(null);
  const [dropParsing, setDropParsing] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const dropInputRef = useRef<HTMLInputElement>(null);

  // Ref mirror of `dropped` so async lookup callbacks see the current value -
  // an amount that came from a dropped PDF must never be overridden.
  const droppedStateRef = useRef<ParsedPdf | null>(null);
  useEffect(() => { droppedStateRef.current = dropped; }, [dropped]);

  const isPosMode = searchParams.get('mode') === 'pos';
  const plShortId = searchParams.get('pl');

  // Payment link state - only populated when ?pl= is present
  const [payLink, setPayLink] = useState<PayLinkData | null>(null);
  const [payLinkError, setPayLinkError] = useState<string | null>(null);
  const [payLinkLoading, setPayLinkLoading] = useState(false);

  let payload: Payload | null = null;
  try {
    const raw = searchParams.get('payload');
    if (raw) payload = JSON.parse(raw);
  } catch { /* ignore */ }

  const pdf = payload?.parsedPdf;
  const parsedAmount = (pdf?.amount && pdf.amount !== 'null') ? pdf.amount : null;
  // Per-invoice currency resolution: a payer-provided PDF wins, then the
  // BCC-ledger invoice matched by reference, then an explicit ?c= template
  // param, then the merchant's default. Single-currency merchants never hit
  // anything past the last step.
  const cParamRaw = searchParams.get('c');
  const cParam = cParamRaw && /^[A-Za-z]{3}$/.test(cParamRaw) ? cParamRaw.toUpperCase() : null;
  const pdfCurrency = (pdf?.currency && pdf.currency !== 'null') ? pdf.currency : null;
  const droppedCurrency = (dropped?.currency && dropped.currency !== 'null') ? dropped.currency : null;
  const currency = pdfCurrency ?? droppedCurrency ?? ledgerCurrency ?? cParam ?? merchant?.currency ?? 'EUR';
  const reference = (pdf?.reference && pdf.reference !== 'null' && pdf.reference !== '-') ? pdf.reference : (pdf?.invoice_number && pdf.invoice_number !== 'null' && pdf.invoice_number !== '-' ? pdf.invoice_number : null);
  const invoiceIban =
    ((pdf?.iban && pdf.iban !== 'null') ? pdf.iban : null) ??
    ((dropped?.iban && dropped.iban !== 'null') ? dropped.iban : null);
  const iban = invoiceIban ?? (merchant?.iban ?? null);
  // Fraud/typo guard: the invoice shows a different account than the one the
  // merchant registered with HexaBee.
  const ibanMismatch = !!(
    invoiceIban && merchant?.iban &&
    invoiceIban.replace(/\s/g, '').toUpperCase() !== merchant.iban.replace(/\s/g, '').toUpperCase()
  );

  const effectiveReference = reference || manualReference || null;
  const effectiveAmount = parsedAmount || (manualAmount.trim() ? manualAmount.trim().replace(',', '.') : null);

  const formattedAmount = effectiveAmount
    ? new Intl.NumberFormat('en-EU', { style: 'currency', currency: currency || 'EUR' }).format(Number(effectiveAmount))
    : null;

  useEffect(() => {
    if (!slug) return;
    fetch(`/api/pay/${slug}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (!data) setNotFound(true); else setMerchant(data); });

    // POS mode: skip extension detection entirely
    if (isPosMode) return;

    // Payment link mode: fetch link data, bypass extension detection
    if (plShortId) {
      setPayLinkLoading(true);
      fetch(`/api/pay/payment-link/${plShortId}`)
        .then(async r => ({ data: await r.json(), status: r.status }))
        .then(({ data, status }) => {
          if (status === 200) setPayLink(data);
          else setPayLinkError(data.detail || t.checkout.linkFetchError);
        })
        .catch(() => setPayLinkError(t.checkout.linkFetchError))
        .finally(() => setPayLinkLoading(false));
      return;
    }

    // Prefill from mail-merge URL params: ?a=<amount>&r=<reference>
    // (accounting software substitutes these per recipient at send time)
    const a = searchParams.get('a');
    const r = searchParams.get('r');
    if (a) {
      const n = Number(String(a).replace(',', '.'));
      if (Number.isFinite(n) && n > 0 && n <= 100000) setManualAmount(n.toFixed(2));
    }
    if (r) {
      const prefill = String(r).trim().slice(0, 100);
      setManualReference(prefill);
      lookupInvoice(prefill);
    }

  }, [slug, isPosMode, plShortId]); // eslint-disable-line react-hooks/exhaustive-deps

  const payerCoversFee = merchant?.fee_mode === 'payer';
  // Flat on the Baltic rail, and zero when the merchant absorbs it.
  const flatFee = montonioFee(merchant?.payment_rail, merchant?.fee_mode);
  const bareLink = !searchParams.get('a') && !searchParams.get('r') && !dropped;
  const showInbox = bareLink && !!merchant?.uses_ledger && !showManual;

  // Look up a BCC-ingested invoice by reference. Fills the amount when the
  // invoice is unpaid; warns when it's already paid. Silent when not found
  // (most merchants don't use the BCC inbox) or on any error.
  async function lookupInvoice(ref: string) {
    const trimmed = ref.trim();
    // Cleared or replaced reference: drop the block first and unconditionally.
    // A stale "nothing to pay" would hide the payment buttons on the next
    // invoice the payer looks up, which is a far worse failure than a stale
    // note, and the early return below means an emptied field never reaches the
    // reset further down.
    setNothingToPay(false);
    setAlreadyPaid(false);
    setPurposeFromLedger(null);
    if (!trimmed) return;
    setInvoiceNote(null);
    try {
      const res = await fetch(`/api/pay/${slug}/invoice-lookup?ref=${encodeURIComponent(trimmed)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (!data.found) return;
      const invNumber = String(data.invoice_number ?? trimmed);
      // Null unless this merchant's payments actually carry it - the lookup
      // applies that condition, so the page can simply show what it is given.
      setPurposeFromLedger(
        typeof data.payment_purpose === 'string' && data.payment_purpose.trim()
          ? data.payment_purpose.trim()
          : null
      );
      if (data.currency && /^[A-Za-z]{3}$/.test(String(data.currency))) {
        setLedgerCurrency(String(data.currency).toUpperCase());
      }
      if (data.status === 'issued' && data.nothing_to_pay) {
        // Read correctly, and there is simply nothing owed: the merchant's
        // invoice applies a prepayment and settles to zero or to a credit. Say
        // so and take the payment buttons away, rather than leaving a payer to
        // work out why the amount will not fill (2026-10-02).
        setNothingToPay(true);
        setInvoiceNote({ kind: 'settled', number: invNumber });
      } else if (data.status === 'issued') {
        // Dropped-PDF amount wins - only fill when no PDF was dropped
        const amountNum = Number(data.amount);
        if (!droppedStateRef.current && Number.isFinite(amountNum) && amountNum > 0) {
          setManualAmount(amountNum.toFixed(2));
        }
        setInvoiceNote({ kind: 'found', number: invNumber });
      } else if (data.status === 'paid') {
        // Blocks the payment rather than warning about it. The ledger is
        // closed by a webhook, by the merchant ticking it off, or by their own
        // accounting - in every one of those the money really arrived, so
        // there is nothing here to pay.
        setAlreadyPaid(true);
        setInvoiceNote({ kind: 'paid', number: invNumber });
      }
    } catch { /* silent - lookup is best-effort */ }
  }

  async function handleInvoiceFile(file: File) {
    if (!file || dropParsing) return;

    // A new invoice replaces the last one completely.
    //
    // Dropping NUOM-2691 (settled to nothing) and then VAL24535 (whose amount
    // this parser could not read) left the previous invoice's reference in the
    // field and its "nothing to pay" note on screen, beside a live payment
    // button: three answers from two invoices on one page (2026-10-06).
    //
    // Clearing inside each branch was never going to be enough - the branches
    // only know what they are about to set, not what the last drop set. Every
    // field a drop can fill is therefore cleared here, where the drop begins,
    // so a field added later cannot quietly inherit the same bug.
    setDropError(null);
    setDropped(null);
    setManualAmount('');
    setManualReference('');
    setInvoiceNote(null);
    setNothingToPay(false);
    setAlreadyPaid(false);
    setPurposeFromPdf(null);
    // These two belong to an invoice found by reference, which is now a
    // different document. A ledger lookup re-runs if the payer edits the
    // reference, and /api/payment/montonio re-reads the ledger server-side
    // regardless, so nothing authoritative is lost by dropping them.
    setPurposeFromLedger(null);
    setLedgerCurrency(null);
    setDropParsing(true);
    try {
      const fd = new FormData();
      fd.append('file', file, file.name);
      fd.append('merchantSlug', slug);
      const res = await fetch('/api/invoice/parse', { method: 'POST', body: fd });
      const data = await res.json();
      if (!data.success) { setDropError(data.error || t.checkout.dropReadError); return; }
      setDropped(data);
      const refFromPdf = (data.invoice_number && data.invoice_number !== 'null' && data.invoice_number !== '-') ? String(data.invoice_number) : null;
      if (refFromPdf) setManualReference(refFromPdf);

      // A dropped invoice can settle to nothing, and this path had no answer
      // for that until 2026-10-06. `Number(amount) > 0` sent a zero or a credit
      // down the "could not find the amount" branch, which was wrong twice
      // over: the message contradicted the green "invoice read" box right above
      // it, and - far worse - the amount field kept whatever the PREVIOUS
      // invoice had left in it, so the payment button offered someone else's
      // total to a payer who owed nothing. Seen on a real NUOM-2691 drop, where
      // the page asked for EUR 317.76 on an invoice payable at 0.00.
      //
      // Same three states the ledger lookup already distinguishes, reached here
      // from the document itself: nothing owed, a real amount, or genuinely
      // unreadable. The predicates come from lib/invoice-amount.ts rather than
      // being re-derived - this was the one surface that had not asked them.
      if (isSettledToNothing(data.amount)) {
        setManualAmount('');
        setNothingToPay(true);
        setInvoiceNote({ kind: 'settled', number: refFromPdf ?? '' });
      } else if (isPayable(data.amount)) {
        setManualAmount(String(data.amount));
        setNothingToPay(false);
      } else {
        // Clear it rather than leave the last invoice's number sitting in a
        // field the message has just told the payer to fill in themselves.
        setManualAmount('');
        setNothingToPay(false);
        setDropError(t.checkout.dropNoAmount);
      }
      const purpose = (data.payment_purpose && data.payment_purpose !== 'null' && data.payment_purpose !== '-') ? String(data.payment_purpose) : null;
      setPurposeFromPdf(purpose);
    } catch {
      setDropError(t.checkout.dropReadError);
    } finally {
      setDropParsing(false);
    }
  }

  async function handleStripe(methodId: string) {
    // Merchant IBAN is display-only (manual transfer info) - card/Stripe
    // payments resolve the Connect account server-side and must not require it.
    if (!effectiveAmount) return;
    setError(null); setLoading(methodId);
    try {
      // On the Montonio rail the flat fee is added server-side, so the plain
      // invoice amount goes out - grossing up here as well would charge twice.
      const chargedAmount = payerCoversFee && merchant?.payment_rail !== 'montonio' && methodId !== 'esto'
        ? grossUpAmountStr(effectiveAmount, currency, methodId)
        : effectiveAmount;
      const res = await createPaymentSession({
        rail: merchant?.payment_rail,
        slug,
        methodId,
        amount: chargedAmount,
        currency,
        reference: effectiveReference,
        email: payload?.email ?? 'demo@hexabee.com',
        purposeFromPdf,
        adminInvoiceId: payload?.admin_invoice_id ?? null,
      });
      const data = await res.json();
      if (!res.ok || !data.payment_url) { setError(data.error || t.sessionError); return; }
      window.location.href = data.payment_url;
    } catch (err) { setError(err instanceof Error ? err.message : t.networkError); }
    finally { setLoading(null); }
  }

  if (notFound) return (
    <main style={s.page}>
      <div style={s.card}>
        <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />
        <p style={{ textAlign: 'center', color: 'var(--muted)' }}>{t.checkout.linkNotFound}</p>
      </div>
    </main>
  );

  if (!merchant) return <main style={s.page}><p style={{ color: 'var(--muted)' }}>{t.loading}</p></main>;

  // ── POS mode: clean in-person form, no extension logic ──
  if (isPosMode) return <PosScreen merchant={merchant} slug={slug} />;

  // ── Payment link mode (?pl=xxx) ──
  if (plShortId) {
    if (payLinkLoading) return <main style={s.page}><div style={s.card}><img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} /><p style={{ textAlign: 'center', color: 'var(--muted)' }}>{t.loading}</p></div></main>;
    if (payLinkError) return (
      <main style={s.page}>
        <div style={s.card}>
          <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />
          <p style={{ textAlign: 'center', fontWeight: 700, fontSize: 16, margin: '0 0 8px' }}>{t.checkout.linkUnavailable}</p>
          <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>{payLinkError}</p>
        </div>
      </main>
    );
    if (payLink) return <PayLinkScreen payLink={payLink} merchant={merchant} slug={slug} />;
  }

  const visibleMethods = withEsto(
    visibleMethodsFor(merchant.payment_rail, currency, merchant.enabled_methods),
    currency,
    merchant.enabled_methods
  );

  // Part-way through onboarding: no rail works yet. Rendering pay buttons here
  // would hand the payer a failure that is not theirs to understand.
  const notAcceptingYet = merchant.accepting_payments === false;

  // Extension payload → full payment screen
  if (payload) return (
    <>
      <main style={{ ...s.page, minHeight: '100vh', height: 'auto' }}>
        <div style={s.card}>
          <PayLangToggle />
          <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />
          <p style={s.subtitle}>{t.checkout.invoicePayment}</p>
          {parsedAmount ? (
            <div style={s.amountBlock}>{formattedAmount}</div>
          ) : (
            <div style={{ margin: '16px 0 20px' }}>
              <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', marginBottom: 8 }}>{t.checkout.amountNotDetected}</p>
              <div style={{ position: 'relative' }}>
                <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 32, fontWeight: 800, color: 'var(--muted)', pointerEvents: 'none' }}>
                  {CURRENCY_SYMBOLS[currency] ?? currency}
                </span>
                <input
                  style={{ ...s.amountInput, textAlign: 'right', paddingLeft: 44 }}
                  type="number"
                  placeholder="0.00"
                  min="0"
                  step="0.01"
                  value={manualAmount}
                  onChange={e => setManualAmount(e.target.value)}
                />
              </div>
            </div>
          )}
          <div style={s.details}>
            <Row label={t.checkout.payee} value={merchant.business_name} />
            {reference ? (
              <Row label={t.checkout.reference} value={reference} />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--muted)', fontSize: 14 }}>{t.checkout.reference} {t.checkout.optional}</span>
                <input
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 14, background: 'var(--surface)', color: 'var(--text)' }}
                  type="text"
                  placeholder={t.checkout.referencePlaceholder}
                  value={manualReference}
                  onChange={e => setManualReference(e.target.value)}
                />
              </div>
            )}
            {merchant.sort_code ? (
              <>
                <Row label={t.checkout.sortCode} value={merchant.sort_code} mono />
                <Row label={t.checkout.accountNumber} value={merchant.account_number ?? ''} mono />
              </>
            ) : (
              iban ? <Row label={t.checkout.iban} value={iban} mono /> : null
            )}
          </div>
          {ibanMismatch && (
            <p style={{ fontSize: 12, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 10px', margin: '10px 0 0' }}>
              {t.checkout.ibanMismatch(merchant.business_name)}
            </p>
          )}
          {error && <p style={s.errorText}>{error}</p>}
          <p style={s.howToPay}>{t.checkout.howToPay}</p>
          {notAcceptingYet && (
            <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: '8px 0 14px' }}>
              {t.checkout.notAcceptingYet}
            </p>
          )}
          {!notAcceptingYet && !nothingToPay && !alreadyPaid && (payerCoversFee || flatFee > 0) && effectiveAmount && (
            <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--muted)', margin: '-4px 0 10px' }}>
              {t.checkout.feeIncluded}
            </p>
          )}
          <div style={s.methodList}>
            {(notAcceptingYet || nothingToPay || alreadyPaid ? [] : visibleMethods).map(method => (
              <div key={method.id} style={s.methodCard}>
                <div style={s.methodInfo}>
                  <span style={s.methodName}>{t.methodNames[method.id] ?? method.name}</span>
                  <span style={s.methodDesc}>{t.methodDescs[method.id] ?? method.description}</span>
                </div>
                {method.type === 'stripe' || method.type === 'stripe_bank' || method.type === 'montonio' || method.type === 'esto' ? (
                  <button
                    style={{ ...s.payBtn, opacity: (!!loading || !effectiveAmount) ? 0.6 : 1, cursor: (!!loading || !effectiveAmount) ? 'not-allowed' : 'pointer' }}
                    onClick={() => handleStripe(method.id)}
                    disabled={!!loading || !effectiveAmount}
                  >
                    {loading === method.id
                      ? t.redirecting
                      : method.type === 'esto' && effectiveAmount
                        // The invoice amount, never a fee: the merchant covers it here.
                        ? t.checkout.payAmount(new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'EUR' }).format(Number(effectiveAmount)))
                      : method.type === 'montonio' && effectiveAmount
                        ? (flatFee > 0
                            ? t.checkout.payAmount(EUR.format(Number(effectiveAmount) + flatFee))
                            : t.checkout.pay)
                        : payerCoversFee && effectiveAmount
                          ? t.checkout.payAmount(new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'EUR' }).format(Number(grossUpAmountStr(effectiveAmount, currency, method.id))))
                          : t.checkout.pay}
                  </button>
                ) : (
                  <span style={s.soonBadge}>{t.checkout.soon}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </main>
    </>
  );

  // Default screen (no extension payload) - PDF drop + prefillable manual entry
  return (
    <>
      <main style={{ ...s.page, minHeight: '100vh', height: 'auto' }}>
        <div style={s.card}>
          <PayLangToggle />
          <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 80, display: 'block', margin: '0 auto 20px' }} />
          <p style={s.subtitle}>{t.checkout.invoicePayment}</p>

          {showInbox ? (
            <PayerInbox slug={slug} merchantName={merchant.business_name} onManual={() => setShowManual(true)} />
          ) : (
          <>
          {bareLink && merchant.uses_ledger && (
            <p style={{ textAlign: 'center', margin: '8px 0 0' }}>
              <button
                type="button"
                onClick={() => setShowManual(false)}
                style={{ background: 'none', border: 'none', padding: 0, color: 'var(--muted)', fontSize: 12, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}
              >
                {t.inbox.backToInbox}
              </button>
            </p>
          )}
          {/* Invoice PDF drop zone - fills amount/reference via /api/invoice/parse */}
          <div
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) handleInvoiceFile(f); }}
            onClick={() => dropInputRef.current?.click()}
            style={{ border: `2px dashed ${dropped ? '#86efac' : 'var(--border)'}`, borderRadius: 12, padding: '16px 14px', textAlign: 'center', cursor: 'pointer', margin: '14px 0 12px', background: dropped ? '#f0fdf4' : 'var(--bg)' }}
          >
            <input
              ref={dropInputRef}
              type="file"
              accept="application/pdf"
              style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; if (f) handleInvoiceFile(f); e.target.value = ''; }}
            />
            {dropParsing ? (
              <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>{t.checkout.dropReading}</p>
            ) : dropped ? (
              // Do not claim the fields were filled when the line right below
              // says the amount was not found - both messages were on screen at
              // once, flatly contradicting each other (2026-10-06). An invoice
              // that settles to nothing is not an error and keeps the full text;
              // its note appears under the reference instead.
              <p style={{ margin: 0, fontSize: 13, color: '#15803d', fontWeight: 600 }}>
                {dropError ? t.checkout.dropDonePartial : t.checkout.dropDone}
              </p>
            ) : (
              <>
                <p style={{ margin: '0 0 2px', fontSize: 14, fontWeight: 600 }}>{t.checkout.dropTitle}</p>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>{t.checkout.dropSub}</p>
              </>
            )}
          </div>
          {dropError && <p style={{ fontSize: 12, color: '#b45309', textAlign: 'center', margin: '0 0 10px' }}>{dropError}</p>}

          <div style={{ margin: '4px 0 20px' }}>
            <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', marginBottom: 8 }}>{t.checkout.amount}</p>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 32, fontWeight: 800, color: 'var(--muted)', pointerEvents: 'none' }}>
                {CURRENCY_SYMBOLS[currency] ?? currency}
              </span>
              <input
                style={{ ...s.amountInput, textAlign: 'right', paddingLeft: 44 }}
                type="number"
                placeholder="0.00"
                min="0"
                step="0.01"
                value={manualAmount}
                onChange={e => setManualAmount(e.target.value)}
              />
            </div>
          </div>
          <div style={s.details}>
            <Row label={t.checkout.payee} value={merchant.business_name} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ color: 'var(--muted)', fontSize: 14 }}>{t.checkout.reference} {t.checkout.optional}</span>
              <input
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 14, background: 'var(--surface)', color: 'var(--text)' }}
                type="text"
                placeholder={t.checkout.referencePlaceholder}
                value={manualReference}
                onChange={e => setManualReference(e.target.value)}
                onBlur={e => lookupInvoice(e.target.value)}
              />
              {/* The field above is the reference, used to match the payment to
                  an invoice, and it is labelled "purpose" - so without this the
                  payer reads the invoice number and assumes that is what their
                  bank will show. Worse, their invoice told them to quote a
                  purpose, so a payer who cannot see that it is already composed
                  stops and does not pay at all. That is why this line is worth
                  what it costs; see /api/pay/[slug]/invoice-lookup.

                  ⚠️ The two sources are NOT gated in the same place, and the
                  PDF one was not gated at all until 2026-11-02:
                  - `purposeFromLedger` arrives already filtered - the lookup
                    reads `use_invoice_payment_purpose` and sends null when it
                    is off.
                  - `purposeFromPdf` is whatever the payer's own file said, so
                    it has to be filtered HERE, against the same flag. Without
                    that, every merchant whose payments carry the reference was
                    promised a description the bank never shows:
                    /api/payment/montonio uses the browser's purpose only when
                    the flag is true. The flag now comes from /api/pay/[slug].

                  `purposeFromPdf` is still SENT to that route regardless, and
                  must stay: on the dropped-PDF path the payer's own file is the
                  only source the ledger cannot supply, and the route applies
                  the same flag before using it. */}
              {(purposeFromLedger ?? (merchant.uses_invoice_purpose ? purposeFromPdf : null)) && (
                <p style={{ fontSize: 12, margin: 0, color: 'var(--muted)' }}>
                  {t.checkout.bankWillShow(
                    (purposeFromLedger ?? purposeFromPdf) as string
                  )}
                </p>
              )}
              {invoiceNote && (
                <p style={{ fontSize: 12, margin: 0, color: invoiceNote.kind === 'found' || invoiceNote.kind === 'paid' ? '#15803d' : '#b45309' }}>
                  {invoiceNote.kind === 'found'
                    ? t.checkout.invoiceFound(invoiceNote.number)
                    : invoiceNote.kind === 'settled'
                      ? t.checkout.invoiceNothingToPay(invoiceNote.number)
                      : t.checkout.invoicePaid(invoiceNote.number)}
                </p>
              )}
            </div>
            {merchant.sort_code ? (
              <>
                <Row label={t.checkout.sortCode} value={merchant.sort_code} mono />
                <Row label={t.checkout.accountNumber} value={merchant.account_number ?? ''} mono />
              </>
            ) : (
              merchant.iban ? <Row label={t.checkout.iban} value={merchant.iban} mono /> : null
            )}
          </div>
          {ibanMismatch && (
            <p style={{ fontSize: 12, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 10px', margin: '10px 0 0' }}>
              {t.checkout.ibanMismatch(merchant.business_name)}
            </p>
          )}
          {error && <p style={s.errorText}>{error}</p>}
          <p style={s.howToPay}>{t.checkout.howToPay}</p>
          {notAcceptingYet && (
            <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: '8px 0 14px' }}>
              {t.checkout.notAcceptingYet}
            </p>
          )}
          {!notAcceptingYet && !nothingToPay && !alreadyPaid && (payerCoversFee || flatFee > 0) && effectiveAmount && (
            <p style={{ textAlign: 'center', fontSize: 12, color: 'var(--muted)', margin: '-4px 0 10px' }}>
              {t.checkout.feeIncluded}
            </p>
          )}
          <div style={s.methodList}>
            {(notAcceptingYet || nothingToPay || alreadyPaid ? [] : visibleMethods).map(method => (
              <div key={method.id} style={s.methodCard}>
                <div style={s.methodInfo}>
                  <span style={s.methodName}>{t.methodNames[method.id] ?? method.name}</span>
                  <span style={s.methodDesc}>{t.methodDescs[method.id] ?? method.description}</span>
                </div>
                {method.type === 'stripe' || method.type === 'stripe_bank' || method.type === 'montonio' || method.type === 'esto' ? (
                  <button
                    style={{ ...s.payBtn, opacity: (!!loading || !effectiveAmount) ? 0.6 : 1, cursor: (!!loading || !effectiveAmount) ? 'not-allowed' : 'pointer' }}
                    onClick={() => handleStripe(method.id)}
                    disabled={!!loading || !effectiveAmount}
                  >
                    {loading === method.id
                      ? t.redirecting
                      : method.type === 'esto' && effectiveAmount
                        // The invoice amount, never a fee: the merchant covers it here.
                        ? t.checkout.payAmount(new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'EUR' }).format(Number(effectiveAmount)))
                      : method.type === 'montonio' && effectiveAmount
                        ? (flatFee > 0
                            ? t.checkout.payAmount(EUR.format(Number(effectiveAmount) + flatFee))
                            : t.checkout.pay)
                        : payerCoversFee && effectiveAmount
                          ? t.checkout.payAmount(new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency || 'EUR' }).format(Number(grossUpAmountStr(effectiveAmount, currency, method.id))))
                          : t.checkout.pay}
                  </button>
                ) : (
                  <span style={s.soonBadge}>{t.checkout.soon}</span>
                )}
              </div>
            ))}
          </div>


          </>
          )}

          {/* The "do you run a business too?" line used to live here. Moved to
              /payment-success on 2026-10-07: on this page it asked the payer to
              consider our business while they were trying to settle theirs, next
              to the one button that matters. */}
        </div>
      </main>
    </>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, gap: 16 }}>
      <span style={{ color: 'var(--muted)', flexShrink: 0 }}>{label}</span>
      <span style={{ fontWeight: 600, fontFamily: mono ? 'monospace' : 'inherit', wordBreak: 'break-all', textAlign: 'right' }}>{value}</span>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  page: { height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)', padding: '24px 16px' },
  card: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: '36px 32px', maxWidth: 460, width: '100%', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' },
  subtitle: { color: 'var(--muted)', fontSize: 14, margin: '0 0 4px', textAlign: 'center' },
  amountBlock: { fontSize: 42, fontWeight: 800, letterSpacing: '-0.03em', margin: '16px 0 20px', color: 'var(--text)', textAlign: 'center' },
  details: { display: 'flex', flexDirection: 'column', gap: 12, background: 'var(--bg)', borderRadius: 12, padding: '16px 18px', marginBottom: 24 },
  info: { background: 'var(--bg)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 },
  installBtn: { display: 'block', textAlign: 'center', background: 'var(--brand)', color: '#111', fontWeight: 700, fontSize: 15, padding: '14px', borderRadius: 12, textDecoration: 'none' },
  errorText: { color: '#dc2626', fontSize: 13, marginBottom: 12 },
  amountInput: { width: '100%', textAlign: 'center', fontSize: 36, fontWeight: 800, letterSpacing: '-0.03em', padding: '12px 16px', borderRadius: 12, border: '2px solid var(--border)', outline: 'none', background: 'var(--bg)', color: 'var(--text)', boxSizing: 'border-box' },
  howToPay: { fontSize: 11, fontWeight: 700, color: 'var(--muted)', margin: '0 0 10px', textTransform: 'uppercase', letterSpacing: '0.05em' },
  methodList: { display: 'flex', flexDirection: 'column', gap: 8 },
  methodCard: { display: 'flex', alignItems: 'center', gap: 10, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px' },
  methodInfo: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 },
  methodName: { fontSize: 14, fontWeight: 700, color: 'var(--text)' },
  methodDesc: { fontSize: 11, color: 'var(--muted)' },
  feeBadge: { fontSize: 10, fontWeight: 600, background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0', borderRadius: 5, padding: '2px 6px', flexShrink: 0 },
  payBtn: { padding: '7px 14px', borderRadius: 8, border: 'none', background: 'var(--brand)', color: '#111', fontWeight: 700, fontSize: 13, flexShrink: 0 },
  soonBadge: { fontSize: 10, fontWeight: 600, background: '#f5f5f5', color: 'var(--muted)', border: '1px solid var(--border)', borderRadius: 5, padding: '2px 6px', flexShrink: 0 },
};

export default function PaySlugPage() {
  return (
    <Suspense fallback={<main style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading...</main>}>
      <PayLangProvider>
        <PaySlugContent />
      </PayLangProvider>
    </Suspense>
  );
}
