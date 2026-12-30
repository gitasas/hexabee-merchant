'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLang } from '../../../i18n';
import { isOnboardingComplete } from '@/lib/onboarding';
import { shrinkEventImage } from '@/lib/event-image';

type PaymentLink = {
  id: string;
  short_id: string;
  checkout_url: string;
  amount_minor: number | null;
  currency: string;
  reference: string | null;
  status: string;
  used_count: number;
  max_uses: number | null;
  created_at: string;
  updated_at: string;
  fee_mode?: string | null;   // 'merchant' | 'payer' | null on links made before the choice existed
  allow_quantity?: boolean;   // tickets: several per payment; used_count then counts tickets
  ask_buyer?: boolean;        // the payer gives a name and email
  max_per_order?: number | null;
  event_starts_at?: string | null;
  event_venue?: string | null;
  has_image?: boolean;
};

// Only the currencies of the countries HexaBee can actually take a payment in:
// GBP for the UK on Stripe, EUR and PLN for Montonio's countries. Offering USD or
// a Scandinavian currency produced a link nothing could settle.
const CURRENCIES = ['EUR', 'GBP', 'PLN'];

// Mirrors calculateHexabeeFee's standard (card) tier in the payments backend
// (index.js): GBP costs 2% + 20 minor units, other currencies 2.9% + 25.
// Gross-up solves gross − fee(gross) = net.
function grossUpMinor(netMinor: number, currency: string): number {
  if (currency.toUpperCase() === 'GBP') {
    return Math.ceil((netMinor + 20) / (1 - 0.02));
  }
  return Math.ceil((netMinor + 25) / (1 - 0.029));
}

/**
 * What a Montonio payer is charged on top, in minor units.
 *
 * All of it or none of it, as /api/payment/montonio charges: with 'merchant'
 * the payer pays the amount alone. Nothing is baked into a
 * Montonio link's amount - /api/payment/montonio adds this at checkout, for
 * fixed and open amounts alike, because the fee is the same number whatever the
 * payer eventually enters. Grossing up here as well charged the payer a card
 * percentage *and* the flat fee.
 */
function montonioFeeMinor(feeMode: 'merchant' | 'payer'): number {
  return feeMode === 'payer' ? 49 : 0;
}

const STATUS_CLS: Record<string, string> = {
  active: 'is-paid',
  expired: 'is-pending',
  exhausted: 'is-pending',
  disabled: 'is-neutral',
};

export default function PaymentLinksPage() {
  const router = useRouter();
  const { t } = useLang();

  const statusLabels: Record<string, string> = {
    active: t.links.statusActive,
    expired: t.links.statusExpired,
    exhausted: t.links.statusExhausted,
    disabled: t.links.statusDisabled,
  };

  const formatAmount = (amountMinor: number | null, currency: string): string => {
    if (amountMinor === null) return t.links.openAmount;
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amountMinor / 100);
  };

  const formatDate = (iso: string): string =>
    new Date(iso).toLocaleDateString(t.locale, { day: '2-digit', month: 'short', year: 'numeric' });

  const [links, setLinks] = useState<PaymentLink[]>([]);
  // Disabled links stay in the data but leave the list unless asked for:
  // they cannot be paid, and a page full of them buries the live ones.
  const [showDisabled, setShowDisabled] = useState(false);
  const disabledCount = links.filter(l => l.status === 'disabled').length;
  const visibleLinks = showDisabled ? links : links.filter(l => l.status !== 'disabled');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentLink | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [defaultCurrency, setDefaultCurrency] = useState('GBP');
  const [merchantName, setMerchantName] = useState('');
  const [isMontonio, setIsMontonio] = useState(false);

  // Form state
  const [fOpenAmount, setFOpenAmount] = useState(false);
  const [fAmount, setFAmount] = useState('');
  const [fCurrency, setFCurrency] = useState('GBP');
  const [fReference, setFReference] = useState('');
  const [fExpiresAt, setFExpiresAt] = useState('');
  const [fMaxUses, setFMaxUses] = useState('');
  const [fFeeMode, setFFeeMode] = useState<'merchant' | 'payer'>('merchant');
  const [fTickets, setFTickets] = useState(false);
  const [fAskBuyer, setFAskBuyer] = useState(false);
  const [fMaxPerOrder, setFMaxPerOrder] = useState('10');
  const [fEventAt, setFEventAt] = useState('');
  const [fVenue, setFVenue] = useState('');
  const [fromAssistant, setFromAssistant] = useState(false);
  const [fImage, setFImage] = useState<{ content_type: string; data_b64: string; preview: string } | null>(null);

  useEffect(() => {
    fetch('/api/merchant/profile')
      .then(r => {
        if (r.status === 401) { router.push('/merchant/login'); return null; }
        return r.json();
      })
      .then(data => {
        if (!data) return;
        if (!isOnboardingComplete(data)) {
          router.push('/merchant/onboarding');
          return;
        }
        const cur = data.business_currency || 'GBP';
        setDefaultCurrency(cur);
        setFCurrency(cur);
        setMerchantName(data.business_name || '');
        setIsMontonio(data.payment_rail === 'montonio');
        loadLinks();
        prefillFromAssistant();
      });
  }, [router]); // eslint-disable-line react-hooks/exhaustive-deps

  // An AI assistant filled this form in (lib/ai-tools.ts). Only the form: the
  // link exists once the merchant presses Create here.
  async function prefillFromAssistant() {
    const id = new URLSearchParams(window.location.search).get('ai');
    if (!id) return;
    try {
      const r = await fetch(`/api/merchant/ai/drafts/${encodeURIComponent(id)}`);
      const d = r.ok ? (await r.json()).link : null;
      if (!d) { showToast(t.links.aiExpired); return; }
      setFOpenAmount(!d.amount);
      setFAmount(d.amount ?? '');
      setFCurrency('EUR');
      setFReference(d.title);
      setFFeeMode(d.customerPaysFee ? 'payer' : 'merchant');
      setFTickets(d.tickets);
      setFAskBuyer(d.askBuyer);
      if (d.maxPerOrder) setFMaxPerOrder(String(d.maxPerOrder));
      setFMaxUses(d.limit ? String(d.limit) : '');
      setFEventAt(d.eventAt ?? '');
      setFVenue(d.venue ?? '');
      setFromAssistant(true);
      setShowForm(true);
    } catch { showToast(t.links.aiExpired); }
  }

  function loadLinks() {
    setLoading(true);
    fetch('/api/admin/payment-links')
      .then(r => r.ok ? r.json() : [])
      .then(data => setLinks(Array.isArray(data) ? data : []))
      .catch(() => setLinks([]))
      .finally(() => setLoading(false));
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
  }

  function copyUrl(url: string, id: string) {
    navigator.clipboard.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  }

  function sendByEmail(link: PaymentLink) {
    const amountDisplay =
      link.amount_minor === null
        ? t.links.emailAnyAmount
        : formatAmount(link.amount_minor, link.currency);
    const referenceOrDash =
      link.reference && link.reference.trim() ? link.reference : '-';
    const subject = t.links.emailSubject(merchantName);
    const body = t.links.emailBody(link.checkout_url, amountDisplay, referenceOrDash, merchantName);
    const mailto = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = mailto;
  }

  function resetForm() {
    setFOpenAmount(false);
    setFAmount('');
    setFCurrency(defaultCurrency);
    setFReference('');
    setFExpiresAt('');
    setFMaxUses('');
    setFFeeMode('merchant');
    setFTickets(false);
    setFAskBuyer(false);
    setFMaxPerOrder('10');
    setFEventAt('');
    setFVenue('');
    setFImage(null);
    setFormError(null);
    setCreatedLink(null);
    setFromAssistant(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const amountStr = fAmount.trim().replace(',', '.');
    if (!fOpenAmount) {
      const num = parseFloat(amountStr);
      if (!amountStr || isNaN(num) || num <= 0) {
        setFormError(t.links.errInvalidAmount);
        return;
      }
      if (Math.round(num * 100) > 10_000_000) {
        setFormError(t.links.errAmountTooLarge);
        return;
      }
    }

    setSubmitting(true);
    try {
      // fee_mode goes up either way: on Stripe a fixed amount has it baked in
      // and an open amount needs it stored so the pay page can gross up later;
      // on Montonio the checkout adds the flat fee itself, so the stored amount
      // stays the invoice amount and fee_mode is what tells it whether to.
      const body: Record<string, unknown> = { currency: fCurrency, fee_mode: fFeeMode };
      if (!fOpenAmount) {
        const netMinor = Math.round(parseFloat(amountStr) * 100);
        body.amount_minor = fFeeMode === 'payer' && !isMontonio
          ? grossUpMinor(netMinor, fCurrency)
          : netMinor;
      }
      if (fReference.trim()) body.reference = fReference.trim();
      if (fExpiresAt) body.expires_at = new Date(fExpiresAt).toISOString();
      // Tickets: Montonio rail and a fixed price only - the price is what the
      // payment route multiplies, and only that route does.
      if (fTickets && isMontonio && !fOpenAmount) {
        body.allow_quantity = true;
        const mpo = parseInt(fMaxPerOrder, 10);
        body.max_per_order = !isNaN(mpo) && mpo >= 1 ? Math.min(mpo, 100) : 10;
        if (fEventAt) body.event_starts_at = new Date(fEventAt).toISOString();
        if (fVenue.trim()) body.event_venue = fVenue.trim();
      }
      // Name and email from the payer: any amount, Montonio only (that route
      // checks and stores them). A ticket link asks on its own.
      if (fAskBuyer && isMontonio && !(fTickets && !fOpenAmount)) body.ask_buyer = true;
      if (fMaxUses.trim()) {
        const mu = parseInt(fMaxUses, 10);
        if (!isNaN(mu) && mu > 0) body.max_uses = mu;
      }

      const res = await fetch('/api/admin/payment-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.detail || data.error || t.links.errCreateFailed);
        return;
      }
      // The picture goes up after the link exists, because it is stored
      // against the link. A failed upload costs the picture, never the link:
      // it can be added later on the attendee page.
      if (fImage && data.allow_quantity) {
        try {
          const up = await fetch(`/api/admin/payment-links/${data.id}/image`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content_type: fImage.content_type, data_b64: fImage.data_b64 }),
          });
          if (up.ok) data.has_image = true;
          else showToast(t.links.eventImageFailed);
        } catch { showToast(t.links.eventImageFailed); }
      }
      setCreatedLink(data);
      setLinks(prev => [data, ...prev]);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t.common.networkError);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDisable(id: string) {
    if (!window.confirm(t.links.confirmDisable)) return;
    try {
      const res = await fetch(`/api/admin/payment-links/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'disabled' }),
      });
      if (res.ok) {
        setLinks(prev => prev.map(l => l.id === id ? { ...l, status: 'disabled' } : l));
        showToast(t.links.linkDisabled);
      }
    } catch { /* silent */ }
  }

  async function handleDelete(id: string) {
    if (!window.confirm(t.links.confirmDelete)) return;
    try {
      const res = await fetch(`/api/admin/payment-links/${id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { showToast(t.common.networkError); return; }
      if (data.deleted) {
        setLinks(prev => prev.filter(l => l.id !== id));
        showToast(t.links.linkDeleted);
      } else {
        setLinks(prev => prev.map(l => l.id === id ? { ...l, status: 'disabled' } : l));
        showToast(t.links.linkHidden);
      }
    } catch { showToast(t.common.networkError); }
  }

  function openForm() {
    resetForm();
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    resetForm();
  }

  if (loading) return <p className="hb-skeleton">{t.common.loading}</p>;

  return (
    <>
      {toast && <div className="hb-toast">{toast}</div>}

      <div className="hb-page-head">
        <div>
          <h1 className="hb-title">{t.links.title}</h1>
          <p className="hb-sub">{t.links.sub}</p>
        </div>
        <div className="hb-actions">
          <button type="button" className="hb-btn primary" onClick={openForm}>
            {t.links.newLink}
          </button>
        </div>
      </div>

      {/* Create form - collapsed behind the button above */}
      {showForm && createdLink && (
        <div className="hb-card">
          <h2 className="hb-card-title">{t.links.createdTitle}</h2>
          <p className="hb-card-sub">{t.links.createdSub}</p>
          <p className="hb-urlbox">{createdLink.checkout_url}</p>
          <div className="hb-actions">
            <button
              type="button"
              className={`hb-btn ${copiedId === createdLink.id ? 'ok' : 'primary'}`}
              onClick={() => copyUrl(createdLink.checkout_url, createdLink.id)}
            >
              {copiedId === createdLink.id ? t.links.copiedUrl : t.links.copyUrl}
            </button>
            <button type="button" className="hb-btn" onClick={() => sendByEmail(createdLink)}>
              {t.links.sendByEmail}
            </button>
            <button type="button" className="hb-btn" onClick={resetForm}>{t.links.createAnother}</button>
            <button type="button" className="hb-btn" onClick={closeForm}>{t.common.close}</button>
          </div>
        </div>
      )}

      {showForm && !createdLink && (
        <div className="hb-card">
          <h2 className="hb-card-title">{t.links.formTitle}</h2>
          <p className="hb-card-sub">{fromAssistant ? t.links.aiFilled : t.links.formSub}</p>

          <form onSubmit={handleSubmit}>
            <label className="hb-check">
              <input
                type="checkbox"
                checked={fOpenAmount}
                onChange={e => setFOpenAmount(e.target.checked)}
              />
              {t.links.letPayerEnter}
            </label>

            {fOpenAmount ? (
              <label className="hb-field">
                {t.links.currency}
                <select className="hb-input" value={fCurrency} onChange={e => setFCurrency(e.target.value)}>
                  {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
            ) : (
              <div className="hb-grid-2">
                <label className="hb-field">
                  {t.links.amount}
                  <input
                    className="hb-input"
                    type="number"
                    placeholder="0.00"
                    min="0.01"
                    step="0.01"
                    value={fAmount}
                    onChange={e => setFAmount(e.target.value)}
                    required={!fOpenAmount}
                  />
                </label>
                <label className="hb-field">
                  {t.links.currency}
                  <select className="hb-input" value={fCurrency} onChange={e => setFCurrency(e.target.value)}>
                    {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
              </div>
            )}

            {/* Who pays the fee. A fixed amount bakes it in here; an open amount
                cannot, so the choice is stored on the link and applied when the
                payer finally enters a number. Hiding the option for open amounts
                silently forced the merchant to absorb the fee. */}
            {(
              <div className="hb-field">
                {t.links.whoPaysFee}
                <div className="hb-segment">
                  {([
                    { mode: 'merchant' as const, label: t.links.iCoverIt },
                    { mode: 'payer' as const, label: t.links.payerCoversIt },
                  ]).map(opt => (
                    <button
                      key={opt.mode}
                      type="button"
                      className={`hb-btn${fFeeMode === opt.mode ? ' selected' : ''}`}
                      onClick={() => setFFeeMode(opt.mode)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {fFeeMode === 'payer' && fOpenAmount && (
                  <p className="hb-note">
                    {isMontonio
                      ? t.links.feeNoteOpenFlat(formatAmount(montonioFeeMinor(fFeeMode), 'EUR'))
                      : t.links.feeNoteOpen}
                  </p>
                )}
                {fFeeMode === 'payer' && !fOpenAmount && (() => {
                  const netMinor = Math.round(parseFloat(fAmount.trim().replace(',', '.')) * 100);
                  if (!Number.isFinite(netMinor) || netMinor <= 0) return null;
                  // Flat on the Baltic rail, a percentage on Stripe. Quoting the
                  // wrong one tells the merchant a total their payer never sees.
                  const grossMinor = isMontonio
                    ? netMinor + montonioFeeMinor(fFeeMode)
                    : grossUpMinor(netMinor, fCurrency);
                  const feeCurrency = isMontonio ? 'EUR' : fCurrency;
                  return (
                    <p className="hb-note">
                      {(isMontonio ? t.links.feeNoteFlat : t.links.feeNote)(formatAmount(grossMinor, feeCurrency), formatAmount(netMinor, feeCurrency))}
                    </p>
                  );
                })()}
              </div>
            )}

            <label className="hb-field">
              <span>{t.links.reference} <span className="hb-optional">{t.common.optional}</span></span>
              <input
                className="hb-input"
                type="text"
                placeholder={t.links.referencePlaceholder}
                value={fReference}
                onChange={e => setFReference(e.target.value)}
              />
            </label>

            {isMontonio && !fOpenAmount && (
              <div className="hb-field">
                <label className="hb-check">
                  <input type="checkbox" checked={fTickets} onChange={e => setFTickets(e.target.checked)} />
                  {t.links.sellTickets}
                </label>
                <p className="hb-note">{t.links.sellTicketsSub}</p>
                {fTickets && (
                  <>
                    <label className="hb-field">
                      {t.links.maxPerOrder}
                      <input className="hb-input" type="number" min="1" max="100" step="1"
                        value={fMaxPerOrder} onChange={e => setFMaxPerOrder(e.target.value)} />
                    </label>
                    <div className="hb-grid-2">
                      <label className="hb-field">
                        <span>{t.links.eventDate} <span className="hb-optional">{t.common.optional}</span></span>
                        <input className="hb-input" type="datetime-local" value={fEventAt} onChange={e => setFEventAt(e.target.value)} />
                      </label>
                      <label className="hb-field">
                        <span>{t.links.eventVenue} <span className="hb-optional">{t.common.optional}</span></span>
                        <input className="hb-input" type="text" maxLength={200} placeholder={t.links.eventVenuePlaceholder}
                          value={fVenue} onChange={e => setFVenue(e.target.value)} />
                      </label>
                    </div>
                    <label className="hb-field">
                      <span>{t.links.eventImage} <span className="hb-optional">{t.common.optional}</span></span>
                      <input type="file" accept="image/jpeg,image/png,image/webp"
                        onChange={async e => {
                          const f = e.target.files?.[0];
                          if (!f) { setFImage(null); return; }
                          try { setFImage(await shrinkEventImage(f)); }
                          catch { setFImage(null); showToast(t.links.eventImageFailed); }
                        }} />
                      <span className="hb-note">{t.links.eventImageHint}</span>
                    </label>
                    {fImage && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={fImage.preview} alt="" style={{ maxWidth: 320, maxHeight: 180, objectFit: 'cover', borderRadius: 10, display: 'block' }} />
                    )}
                  </>
                )}
              </div>
            )}

            {isMontonio && !(fTickets && !fOpenAmount) && (
              <div className="hb-field">
                <label className="hb-check">
                  <input type="checkbox" checked={fAskBuyer} onChange={e => setFAskBuyer(e.target.checked)} />
                  {t.links.askBuyer}
                </label>
                <p className="hb-note">{t.links.askBuyerSub}</p>
              </div>
            )}

            <div className="hb-grid-2">
              <label className="hb-field">
                <span>{t.links.expiresAt} <span className="hb-optional">{t.common.optional}</span></span>
                <input
                  className="hb-input"
                  type="datetime-local"
                  value={fExpiresAt}
                  onChange={e => setFExpiresAt(e.target.value)}
                />
              </label>
              <label className="hb-field">
                <span>{t.links.maxUses} <span className="hb-optional">{t.common.optional}</span></span>
                <input
                  className="hb-input"
                  type="number"
                  placeholder={t.links.unlimited}
                  min="1"
                  step="1"
                  value={fMaxUses}
                  onChange={e => setFMaxUses(e.target.value)}
                />
              </label>
            </div>

            {formError && <p className="hb-msg err">{formError}</p>}

            <div className="hb-actions" style={{ marginTop: 14 }}>
              <button className="hb-btn primary" type="submit" disabled={submitting}>
                {submitting ? t.links.creating : t.links.create}
              </button>
              <button className="hb-btn" type="button" onClick={closeForm}>{t.common.cancel}</button>
            </div>
          </form>
        </div>
      )}

      <div className="hb-card">
        {links.length === 0 ? (
          <div className="hb-empty">
            <p className="hb-empty-title">{t.links.emptyTitle}</p>
            <p>{t.links.emptySub}</p>
            <button type="button" className="hb-btn primary" onClick={openForm}>
              {t.links.newLink}
            </button>
          </div>
        ) : (
          <div className="hb-table-wrap">
            <table className="hb-table">
              <thead>
                <tr>
                  <th>{t.links.thShortId}</th>
                  <th>{t.links.thAmount}</th>
                  <th>{t.links.thReference}</th>
                  <th>{t.links.thStatus}</th>
                  <th>{t.links.thFee}</th>
                  <th>{t.links.thUses}</th>
                  <th>{t.links.thCreated}</th>
                  <th>{t.links.thActions}</th>
                </tr>
              </thead>
              <tbody>
                {visibleLinks.map(link => {
                  const badgeCls = STATUS_CLS[link.status] ?? STATUS_CLS.disabled;
                  const badgeLabel = statusLabels[link.status] ?? link.status;
                  const isCopied = copiedId === link.id;
                  return (
                    <tr key={link.id}>
                      <td data-label={t.links.thShortId} className="hb-mono">{link.short_id}</td>
                      <td data-label={t.links.thAmount} className="hb-num">{formatAmount(link.amount_minor, link.currency)}</td>
                      <td data-label={t.links.thReference}>{link.reference || '-'}</td>
                      <td data-label={t.links.thStatus}>
                        <span className={`hb-badge ${badgeCls}`}>{badgeLabel}</span>
                      </td>
                      {/* A saved link had to be taken on trust: the choice was
                          stored but never shown, so a merchant could not tell a
                          link where they absorb the fee from one where the payer
                          does. Older links genuinely have no answer. */}
                      <td data-label={t.links.thFee}>
                        {link.fee_mode === 'payer'
                          ? t.links.feePaidByPayer
                          : link.fee_mode === 'merchant'
                            ? t.links.feePaidByMerchant
                            : '-'}
                      </td>
                      <td data-label={t.links.thUses} className="hb-num">
                        {link.used_count}{link.max_uses != null ? ` / ${link.max_uses}` : ''}
                        {link.allow_quantity ? ` ${t.links.ticketsWord}` : ''}
                      </td>
                      <td data-label={t.links.thCreated}>{formatDate(link.created_at)}</td>
                      <td data-label="">
                        <div className="hb-actions">
                          <button
                            type="button"
                            className={`hb-btn sm${isCopied ? ' ok' : ''}`}
                            onClick={() => copyUrl(link.checkout_url, link.id)}
                          >
                            {isCopied ? '✓' : t.links.rowCopy}
                          </button>
                          {(link.allow_quantity || link.ask_buyer) && (
                            <a className="hb-btn sm" href={`/merchant/payment-links/${encodeURIComponent(link.short_id)}`}>
                              {link.allow_quantity ? t.links.rowList : t.links.rowPayers}
                            </a>
                          )}
                          {link.status === 'active' && (
                            <button type="button" className="hb-btn sm" onClick={() => sendByEmail(link)}>
                              {t.links.rowSend}
                            </button>
                          )}
                          {link.status === 'active' && (
                            <button
                              type="button"
                              className="hb-btn sm"
                              style={{ color: 'var(--hb-err)', borderColor: '#fca5a5' }}
                              onClick={() => handleDisable(link.id)}
                            >
                              {t.links.rowDisable}
                            </button>
                          )}
                          {link.used_count === 0 && (
                            <button
                              type="button"
                              className="hb-btn sm"
                              style={{ color: 'var(--hb-err)', borderColor: '#fca5a5' }}
                              onClick={() => handleDelete(link.id)}
                            >
                              {t.links.rowDelete}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {disabledCount > 0 && (
              <button type="button" className="hb-btn sm" style={{ marginTop: 12 }}
                onClick={() => setShowDisabled(v => !v)}>
                {showDisabled ? t.links.hideDisabled : t.links.showDisabled(disabledCount)}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
