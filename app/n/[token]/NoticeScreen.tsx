'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePayLang, PayLangToggle } from '../../pay/i18n';
import { MONTONIO_METHOD_MAP, MONTONIO_PREFERRED, type PayMethod } from '../../pay/methods';

type NoticeInvoice = {
  id: string;
  invoice_number: string;
  amount: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  description: string;
  has_pdf: boolean;
};

type NoticeData = {
  business_name: string;
  slug: string;
  payer_name: string | null;
  payer_code: string;
  accepting_payments: boolean;
  fee: number;
  methods: PayMethod[];
  invoices: NoticeInvoice[];
};

/**
 * The payer ticks which of their older invoices they are paying - all of them
 * by default - and pays them in one payment.
 *
 * Nothing here decides money. The total shown is what `/api/payment/montonio`
 * will charge, because both sum the same open rows and both add the one fee
 * from `montonioFee`; the route re-reads the ledger and refuses (409) a ticked
 * invoice that is no longer open, and the page then reloads the list.
 */
export default function NoticeScreen({ token }: { token: string }) {
  const { t } = usePayLang();
  const [data, setData] = useState<NoticeData | null>(null);
  const [missing, setMissing] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<string | null>(null);
  // A function of the dictionary, resolved at render, so the language toggle
  // still translates a message already on screen.
  const [message, setMessage] = useState<((d: typeof t) => string) | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/notice/${encodeURIComponent(token)}`, { cache: 'no-store' });
      if (res.status === 404) { setMissing(true); return; }
      if (!res.ok) { setMessage(() => (d: typeof t) => d.networkError); return; }
      const json: NoticeData = await res.json();
      setData(json);
      setPicked(new Set(json.invoices.map(i => i.id)));
    } catch {
      setMessage(() => (d: typeof t) => d.networkError);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const chosen = useMemo(() => (data?.invoices ?? []).filter(i => picked.has(i.id)), [data, picked]);
  const subtotalCents = chosen.reduce((sum, i) => sum + Math.round(i.amount * 100), 0);
  const feeCents = chosen.length > 0 ? Math.round((data?.fee ?? 0) * 100) : 0;
  const money = (cents: number) => `€${(cents / 100).toFixed(2)}`;

  function toggle(id: string) {
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function pay(method: PayMethod) {
    if (!data || chosen.length === 0) return;
    setMessage(null);
    setLoading(method.id);
    try {
      const res = await fetch('/api/payment/montonio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merchantSlug: data.slug,
          notice_token: token,
          invoice_ids: chosen.map(i => i.id),
          currency: 'EUR',
          method: MONTONIO_METHOD_MAP[method.id] ?? 'paymentInitiation',
          preferred_method: MONTONIO_PREFERRED[method.id],
          preferred_country: 'LT',
          locale: typeof document !== 'undefined' && document.documentElement.lang === 'en' ? 'en' : 'lt',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setMessage(() => (d: typeof t) => d.notice.stale);
        await load();
        return;
      }
      if (!res.ok || !json.payment_url) {
        if (json?.error) console.warn('[notice] payment refused', json.error);
        setMessage(() => (d: typeof t) => d.sessionError);
        return;
      }
      window.location.href = json.payment_url;
    } catch {
      setMessage(() => (d: typeof t) => d.networkError);
    } finally {
      setLoading(null);
    }
  }

  const cell: React.CSSProperties = { padding: '8px 6px', borderBottom: '1px solid var(--border)', fontSize: 14 };

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', background: 'var(--bg)', padding: '24px 16px' }}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: '28px 22px', maxWidth: 480, width: '100%', boxSizing: 'border-box', boxShadow: '0 4px 24px rgba(0,0,0,0.06)' }}>
        <PayLangToggle />
        <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 64, display: 'block', margin: '0 auto 10px' }} />

        {data && (
          <h2 style={{ textAlign: 'center', fontSize: 18, fontWeight: 800, margin: '0 0 4px' }}>{data.business_name}</h2>
        )}
        <p style={{ textAlign: 'center', fontSize: 13, color: 'var(--muted)', margin: '0 0 18px' }}>{t.notice.title}</p>

        {message && <p style={{ color: '#dc2626', fontSize: 13, margin: '0 0 12px', textAlign: 'center' }}>{message(t)}</p>}

        {missing ? (
          <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>{t.notice.notFound}</p>
        ) : !data ? (
          <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>{t.loading}</p>
        ) : data.invoices.length === 0 ? (
          <p style={{ textAlign: 'center', fontSize: 15, fontWeight: 700 }}>{t.notice.allPaid}</p>
        ) : (
          <>
            {(data.payer_name || data.payer_code) && (
              <p style={{ fontSize: 13, margin: '0 0 10px' }}>
                <span style={{ color: 'var(--muted)' }}>{t.notice.for}: </span>
                <strong>{[data.payer_code, data.payer_name].filter(Boolean).join(' ')}</strong>
              </p>
            )}
            <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>{t.notice.intro}</p>

            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 8 }}>
              <thead>
                <tr>
                  <th style={{ ...cell, width: 28 }} />
                  <th style={{ ...cell, textAlign: 'left', fontSize: 12, color: 'var(--muted)' }}>{t.notice.colInvoice}</th>
                  <th style={{ ...cell, textAlign: 'left', fontSize: 12, color: 'var(--muted)' }}>{t.notice.colDate}</th>
                  <th style={{ ...cell, textAlign: 'right', fontSize: 12, color: 'var(--muted)' }}>{t.notice.colAmount}</th>
                </tr>
              </thead>
              <tbody>
                {data.invoices.map(inv => (
                  <tr key={inv.id} onClick={() => toggle(inv.id)} style={{ cursor: 'pointer' }}>
                    <td style={cell}>
                      <input
                        type="checkbox"
                        checked={picked.has(inv.id)}
                        onChange={() => toggle(inv.id)}
                        onClick={e => e.stopPropagation()}
                        aria-label={inv.invoice_number}
                      />
                    </td>
                    <td style={cell}>
                      <span style={{ fontWeight: 600 }}>{inv.invoice_number}</span>
                      {inv.description && (
                        <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)', fontWeight: 400 }}>{inv.description}</span>
                      )}
                      {inv.has_pdf && (
                        <a
                          href={`/api/notice/${encodeURIComponent(token)}/invoice/${inv.id}`}
                          target="_blank"
                          rel="noreferrer"
                          onClick={e => e.stopPropagation()}
                          style={{ display: 'inline-block', fontSize: 12, marginTop: 2 }}
                        >
                          {t.notice.viewInvoice}
                        </a>
                      )}
                    </td>
                    <td style={{ ...cell, color: 'var(--muted)' }}>{inv.issue_date ?? ''}</td>
                    <td style={{ ...cell, textAlign: 'right', whiteSpace: 'nowrap' }}>{money(Math.round(inv.amount * 100))}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end', marginBottom: 14 }}>
              <button type="button" onClick={() => setPicked(new Set(data.invoices.map(i => i.id)))}
                style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 12, textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>
                {t.notice.selectAll}
              </button>
              <button type="button" onClick={() => setPicked(new Set())}
                style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 12, textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>
                {t.notice.selectNone}
              </button>
            </div>

            <div style={{ background: 'var(--bg)', borderRadius: 12, padding: '12px 14px', marginBottom: 18, fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ color: 'var(--muted)' }}>{t.notice.selected} ({chosen.length})</span>
                <span style={{ fontWeight: 600 }}>{money(subtotalCents)}</span>
              </div>
              {feeCents > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--muted)' }}>{t.notice.fee}</span>
                  <span style={{ fontWeight: 600 }}>{money(feeCents)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16 }}>
                <span style={{ fontWeight: 700 }}>{t.notice.total}</span>
                <span style={{ fontWeight: 800 }}>{money(subtotalCents + feeCents)}</span>
              </div>
            </div>

            {!data.accepting_payments ? (
              <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>{t.tap.notAccepting}</p>
            ) : chosen.length === 0 ? (
              <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>{t.notice.nothingSelected}</p>
            ) : (
              <>
                <p style={{ fontSize: 12, color: 'var(--muted)', margin: '0 0 10px', textAlign: 'center' }}>{t.notice.choose}</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {data.methods.map(m => (
                    <button
                      key={m.id}
                      onClick={() => pay(m)}
                      disabled={!!loading}
                      style={{ width: '100%', padding: 14, borderRadius: 12, border: 'none', background: loading ? 'var(--border)' : 'var(--brand)', color: '#111', fontWeight: 800, fontSize: 16, cursor: loading ? 'not-allowed' : 'pointer' }}
                    >
                      {loading === m.id ? t.redirecting : `${m.icon}  ${t.methodNames[m.id] ?? m.name}`}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
