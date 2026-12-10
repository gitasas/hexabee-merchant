'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLang } from '../../../../i18n';

type Buyer = {
  id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  buyer_phone: string | null;
  quantity: number;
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
export default function PaymentLinkListPage() {
  const { shortId } = useParams<{ shortId: string }>();
  const { t } = useLang();
  const [rows, setRows] = useState<Buyer[] | null>(null);
  const [failed, setFailed] = useState(false);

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
          <h1 className="hb-title">{t.links.listTitle}{event ? `: ${event}` : ''}</h1>
          <p className="hb-sub">{t.links.listSub}</p>
        </div>
        <div className="hb-actions hb-noprint">
          <button type="button" className="hb-btn primary" onClick={() => window.print()} disabled={!rows?.length}>
            {t.links.listPrint}
          </button>
        </div>
      </div>

      <div className="hb-card">
        {failed ? (
          <p className="hb-msg err">{t.links.listLoadFailed}</p>
        ) : rows === null ? (
          <p className="hb-skeleton">{t.common.loading}</p>
        ) : rows.length === 0 ? (
          <p>{t.links.listEmpty}</p>
        ) : (
          <>
            <p style={{ marginTop: 0, fontWeight: 600 }}>{t.links.listTotal(rows.length, tickets)}</p>
            <div className="hb-table-wrap">
              <table className="hb-table">
                <thead>
                  <tr>
                    <th>{t.links.listThCheck}</th>
                    <th>{t.links.listThName}</th>
                    <th>{t.links.listThContact}</th>
                    <th>{t.links.listThQty}</th>
                    <th>{t.links.listThAmount}</th>
                    <th>{t.links.listThWhen}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      <td data-label={t.links.listThCheck}><input type="checkbox" aria-label={t.links.listThCheck} /></td>
                      <td data-label={t.links.listThName}>{r.buyer_name || t.links.listNoName}</td>
                      <td data-label={t.links.listThContact}>
                        {r.buyer_email && <div><a href={`mailto:${r.buyer_email}`}>{r.buyer_email}</a></div>}
                        {r.buyer_phone && <div><a href={`tel:${r.buyer_phone}`}>{r.buyer_phone}</a></div>}
                        {!r.buyer_email && !r.buyer_phone && '-'}
                      </td>
                      <td data-label={t.links.listThQty} className="hb-num">{r.quantity}</td>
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
