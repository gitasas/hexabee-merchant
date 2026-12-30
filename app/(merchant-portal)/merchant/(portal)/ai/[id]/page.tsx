'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useLang, type Dict } from '../../../../i18n';

type Draft = {
  status: 'pending' | 'working' | 'issued' | 'sent' | 'cancelled' | 'expired';
  client: string; amount_cents: number; number: string | null;
  name: string; email: string; email_cc: string; due_date: string;
  purpose: string | null;
  letters: { id: 'prepared' | 'mine' | 'standard'; subject: string; body: string }[];
};
type Msg = (t: Dict) => string;

const ERRORS: Record<string, Msg> = {
  not_ready: t => t.ai.notReady, numbering: t => t.ai.numbering, rate_limited: t => t.ai.rateLimited,
  busy: t => t.ai.busy, expired: t => t.ai.expired, not_found: t => t.ai.notFound,
  bad_letter: t => t.ai.badLetter,
};

/** An invoice an assistant prepared. The button here is what creates and sends it. */
export default function AiDraftPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLang();
  const router = useRouter();
  const [d, setD] = useState<Draft | null>(null);
  const [error, setError] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const [purpose, setPurpose] = useState<string | null>(null);
  const [letter, setLetter] = useState<{ id: string; subject: string; body: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/merchant/ai/drafts/${id}`);
      if (r.ok) {
        const data = await r.json();
        // A prepared payment link is finished in the ordinary form.
        if (data.link) { router.replace(`/merchant/payment-links?ai=${id}`); return; }
        setD(data);
        setPurpose(cur => cur ?? data.purpose);
        setLetter(cur => cur ?? data.letters[0] ?? null);
      } else setError(() => (x: Dict) => (r.status === 404 ? x.ai.notFound : x.ai.loadFailed));
    } catch { setError(() => (x: Dict) => x.ai.loadFailed); }
  }, [id, router]);
  useEffect(() => { load(); }, [load]);

  async function act(action: 'send' | 'cancel') {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/merchant/ai/drafts/${id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, letter, ...(purpose !== null ? { purpose } : {}) }),
      });
      const data = await r.json().catch(() => ({}));
      // "Created but not sent" is said by the page itself, from the status.
      if (!r.ok && data.error !== 'not_sent') setError(() => ERRORS[data.error] ?? ((x: Dict) => x.ai.failed));
    } catch {
      setError(() => (x: Dict) => x.ai.failed);
    }
    await load();
    setBusy(false);
  }

  const open = d?.status === 'pending' || d?.status === 'issued';
  const note = !d ? null
    : d.status === 'pending' ? t.ai.draftBy(d.client)
    : d.status === 'issued' ? t.ai.issuedNotSent(d.number ?? '')
    : d.status === 'sent' ? t.ai.sent(d.number ?? '')
    : d.status === 'cancelled' ? t.ai.cancelled
    : d.status === 'expired' ? t.ai.expired : t.ai.busy;

  return (
    <div style={{ maxWidth: 560 }}>
      <div className="hb-page-head"><div>
        <h1 className="hb-title">{t.ai.draftTitle}</h1>
        {note && <p className="hb-sub">{note}</p>}
      </div></div>
      {d && d.status !== 'cancelled' && d.status !== 'expired' && (
        <div className="hb-card">
          <Row k={t.ai.customer} v={d.name} />
          <Row k={t.ai.email} v={[d.email, d.email_cc].filter(Boolean).join(', ')} />
          <Row k={t.ai.due} v={d.due_date} />
          <Row k={t.ai.total} v={`${(d.amount_cents / 100).toFixed(2)} EUR`} big />
          {d.status === 'pending' && purpose !== null && (
            <label className="hb-field" style={{ marginTop: 8 }}>{t.ai.purpose}
              <input className="hb-input" maxLength={140} value={purpose} placeholder={t.ai.purposeEmpty} onChange={e => setPurpose(e.target.value)} />
              <span className="hb-note">{t.ai.purposeNote}</span>
            </label>
          )}
          {open && letter && (
            <div style={{ marginTop: 14, borderTop: '1px solid var(--hb-line, #eee)', paddingTop: 14 }}>
              <strong>{t.ai.letterTitle}</strong>
              {d.letters.length > 1 && (
                <div className="hb-segment" style={{ marginTop: 10 }}>
                  {d.letters.map(l => (
                    <button key={l.id} type="button" className={`hb-btn sm${letter.id === l.id ? ' selected' : ''}`} onClick={() => setLetter(l)}>
                      {t.ai.letterKind[l.id]}
                    </button>
                  ))}
                </div>
              )}
              <label className="hb-field" style={{ marginTop: 12 }}>{t.ai.letterSubject}
                <input className="hb-input" maxLength={200} value={letter.subject} onChange={e => setLetter({ ...letter, subject: e.target.value })} />
              </label>
              <label className="hb-field">{t.ai.letterBody}
                <textarea className="hb-input" rows={12} maxLength={5000} style={{ height: 'auto', resize: 'vertical', lineHeight: 1.5, fontFamily: 'inherit' }}
                  value={letter.body} onChange={e => setLetter({ ...letter, body: e.target.value })} />
              </label>
              <p className="hb-note">{t.ai.letterNote} <a href="/merchant/settings/sending" style={{ textDecoration: 'underline' }}>{t.ai.letterSettings}</a></p>
            </div>
          )}
          {open && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
              <button className="hb-btn primary" disabled={busy || !letter?.subject.trim() || !letter.body.trim()} onClick={() => act('send')}>
                {busy ? t.ai.sending : d.status === 'issued' ? t.ai.retry : t.ai.send}
              </button>
              <a className="hb-btn" href={`/api/merchant/ai/drafts/${id}/pdf${purpose !== null ? `?purpose=${encodeURIComponent(purpose)}` : ''}`} target="_blank" rel="noreferrer">{t.ai.openPdf}</a>
              {d.status === 'pending' && <button className="hb-btn" disabled={busy} onClick={() => act('cancel')}>{t.ai.cancel}</button>}
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" style={{ color: '#a3231a', marginTop: 14 }}>{error(t)}</p>}
      {d && !open && <a className="hb-btn" style={{ marginTop: 16 }} href="/merchant/invoices">{t.ai.toInvoices}</a>}
    </div>
  );
}

function Row({ k, v, big }: { k: string; v: string; big?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0' }}>
      <span style={{ color: '#888' }}>{k}</span>
      <strong style={{ fontSize: big ? 20 : 15, textAlign: 'right', overflowWrap: 'anywhere' }}>{v}</strong>
    </div>
  );
}
