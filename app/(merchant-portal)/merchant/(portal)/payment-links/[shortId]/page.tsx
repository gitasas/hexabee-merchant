'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLang } from '../../../../i18n';
import { shrinkEventImage } from '@/lib/event-image';

type Buyer = {
  id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  buyer_phone: string | null;
  quantity: number;
  checked_in?: number;
  amount: number | null;
  currency: string;
  reference: string | null;
  created_at: string;
};

/**
 * Door list for a ticket payment link (2026-12-10). The receipt each buyer
 * holds is their ticket; this is the merchant's side of it, meant to be
 * printed and ticked off at the entrance.
 */
type LinkInfo = { id: string; short_id: string; allow_quantity?: boolean; ask_buyer?: boolean; event_starts_at?: string | null; event_venue?: string | null; has_image?: boolean };

/** datetime-local wants local time without a zone. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Date, venue and picture of the event, editable after the link exists -
 * the details are often not settled when tickets go on sale.
 */
function EventCard({ shortId }: { shortId: string }) {
  const { t } = useLang();
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [at, setAt] = useState('');
  const [venue, setVenue] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: (d: typeof t) => string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [imgV, setImgV] = useState(0);

  useEffect(() => {
    fetch('/api/admin/payment-links', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : []))
      .then((all: LinkInfo[]) => {
        const l = Array.isArray(all) ? all.find(x => x.short_id === shortId) : undefined;
        if (l) { setLink(l); setAt(toLocalInput(l.event_starts_at)); setVenue(l.event_venue ?? ''); }
      })
      .catch(() => {});
  }, [shortId]);

  if (!link) return null;

  async function save() {
    if (!link) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/admin/payment-links/${link.id}/event`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_starts_at: at ? new Date(at).toISOString() : null, event_venue: venue }),
      });
      setMsg(r.ok ? { ok: true, text: d => d.links.eventSaved } : { ok: false, text: d => d.links.eventSaveFailed });
    } catch { setMsg({ ok: false, text: d => d.links.eventSaveFailed }); }
    finally { setBusy(false); }
  }

  async function upload(f: File) {
    if (!link) return;
    setBusy(true); setMsg(null);
    try {
      const img = await shrinkEventImage(f);
      const r = await fetch(`/api/admin/payment-links/${link.id}/image`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_type: img.content_type, data_b64: img.data_b64 }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setLink({ ...link, has_image: true }); setImgV(v => v + 1);
      setMsg({ ok: true, text: d => d.links.eventSaved });
    } catch { setMsg({ ok: false, text: d => d.links.eventImageFailed }); }
    finally { setBusy(false); }
  }

  async function removeImage() {
    if (!link) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/admin/payment-links/${link.id}/image`, { method: 'DELETE' });
      if (r.ok) setLink({ ...link, has_image: false });
    } finally { setBusy(false); }
  }

  return (
    <div className="hb-card hb-noprint">
      <h2 className="hb-card-title">{t.links.eventCardTitle}</h2>
      <p className="hb-card-sub">{t.links.eventCardSub}</p>
      <div className="hb-grid-2">
        <label className="hb-field">
          {t.links.eventDate}
          <input className="hb-input" type="datetime-local" value={at} onChange={e => setAt(e.target.value)} />
        </label>
        <label className="hb-field">
          {t.links.eventVenue}
          <input className="hb-input" type="text" maxLength={200} placeholder={t.links.eventVenuePlaceholder}
            value={venue} onChange={e => setVenue(e.target.value)} />
        </label>
      </div>
      <label className="hb-field">
        {t.links.eventImage}
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
          onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        <span className="hb-note">{t.links.eventImageHint}</span>
      </label>
      {link.has_image && (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, margin: '4px 0 10px' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/pay/payment-link/${encodeURIComponent(link.short_id)}/image?v=${imgV}`} alt=""
            style={{ maxWidth: 320, maxHeight: 180, objectFit: 'cover', borderRadius: 10 }} />
          <button type="button" className="hb-btn sm" disabled={busy} onClick={removeImage}>{t.links.eventImageRemove}</button>
        </div>
      )}
      {msg && <p className={`hb-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text(t)}</p>}
      <div className="hb-actions">
        <button type="button" className="hb-btn primary" disabled={busy} onClick={save}>{t.links.eventSave}</button>
      </div>
    </div>
  );
}

export default function PaymentLinkListPage() {
  const { shortId } = useParams<{ shortId: string }>();
  const { t } = useLang();
  const [rows, setRows] = useState<Buyer[] | null>(null);
  const [failed, setFailed] = useState(false);
  // A link that only asks who is paying (2026-12-11) has no tickets, no door
  // and no event: the same list, without those parts.
  const [payersOnly, setPayersOnly] = useState(false);

  useEffect(() => {
    fetch('/api/admin/payment-links', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : []))
      .then((all: LinkInfo[]) => {
        const l = Array.isArray(all) ? all.find(x => x.short_id === shortId) : undefined;
        if (l && !l.allow_quantity && l.ask_buyer) setPayersOnly(true);
      })
      .catch(() => {});
  }, [shortId]);

  useEffect(() => {
    fetch(`/api/merchant/payment-links/${encodeURIComponent(shortId)}`, { cache: 'no-store' })
      .then(async r => {
        if (!r.ok) throw new Error(String(r.status));
        const data = await r.json();
        setRows(Array.isArray(data.rows) ? data.rows : []);
      })
      .catch(() => setFailed(true));
  }, [shortId]);

  const tickets = (rows ?? []).reduce((n, r) => n + (r.quantity || 1), 0);
  const arrived = (rows ?? []).reduce((n, r) => n + (r.checked_in || 0), 0);
  const event = rows?.find(r => r.reference)?.reference ?? null;
  const money = (v: number | null, c: string) =>
    v == null ? '-' : new Intl.NumberFormat(t.locale, { style: 'currency', currency: c }).format(v);
  const when = (iso: string) =>
    new Date(iso).toLocaleString(t.locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <>
      <style>{`@media print { .hb-noprint, nav, aside, header { display: none !important; } .hb-card { box-shadow: none !important; border: none !important; } }`}</style>
      <a className="hb-backlink hb-noprint" href="/merchant/payment-links">← {t.links.listBack}</a>
      <div className="hb-page-head">
        <div>
          <h1 className="hb-title">{payersOnly ? t.links.payersTitle : t.links.listTitle}{event ? `: ${event}` : ''}</h1>
          <p className="hb-sub">{payersOnly ? t.links.payersSub : t.links.listSub}</p>
        </div>
        <div className="hb-actions hb-noprint">
          {!payersOnly && <a className="hb-btn primary" href={`/merchant/tickets/scan?link=${shortId}`}>📷 {t.ticketCheck.openScanner}</a>}
          <button type="button" className="hb-btn" onClick={() => window.print()} disabled={!rows?.length}>
            {t.links.listPrint}
          </button>
        </div>
      </div>

      {!payersOnly && <EventCard shortId={shortId} />}

      <div className="hb-card">
        {failed ? (
          <p className="hb-msg err">{t.links.listLoadFailed}</p>
        ) : rows === null ? (
          <p className="hb-skeleton">{t.common.loading}</p>
        ) : rows.length === 0 ? (
          <p>{t.links.listEmpty}</p>
        ) : (
          <>
            <p style={{ marginTop: 0, fontWeight: 600 }}>{payersOnly ? t.links.payersTotal(rows.length) : t.links.listTotal(rows.length, tickets)}</p>
            {arrived > 0 && <p style={{ marginTop: -6, color: '#17692f', fontWeight: 600 }}>{t.links.listArrived(arrived, tickets)}</p>}
            <div className="hb-table-wrap">
              <table className="hb-table">
                <thead>
                  <tr>
                    {!payersOnly && <th>{t.links.listThCheck}</th>}
                    <th>{t.links.listThName}</th>
                    <th>{t.links.listThContact}</th>
                    {!payersOnly && <th>{t.links.listThQty}</th>}
                    <th>{t.links.listThAmount}</th>
                    <th>{t.links.listThWhen}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      {!payersOnly && <td data-label={t.links.listThCheck}><input type="checkbox" aria-label={t.links.listThCheck} /></td>}
                      <td data-label={t.links.listThName}>{r.buyer_name || t.links.listNoName}</td>
                      <td data-label={t.links.listThContact}>
                        {r.buyer_email && <div><a href={`mailto:${r.buyer_email}`}>{r.buyer_email}</a></div>}
                        {r.buyer_phone && <div><a href={`tel:${r.buyer_phone}`}>{r.buyer_phone}</a></div>}
                        {!r.buyer_email && !r.buyer_phone && '-'}
                      </td>
                      {!payersOnly && <td data-label={t.links.listThQty} className="hb-num">{r.quantity}{r.checked_in ? <div style={{ fontSize: 12, color: '#17692f' }}>{t.links.listArrivedRow(r.checked_in)}</div> : null}</td>}
                      <td data-label={t.links.listThAmount} className="hb-num">{money(r.amount, r.currency)}</td>
                      <td data-label={t.links.listThWhen}>{when(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </>
  );
}
