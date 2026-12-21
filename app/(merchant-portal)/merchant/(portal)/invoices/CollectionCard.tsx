'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLang, type Dict } from '../../../i18n';

/**
 * Debt collection (hexabee-backend/app/collection.py): the 30-day warning a
 * natural person must get before their debt goes to a collector, and the list
 * for the collector once the 30 days have run.
 *
 * Shown only for a merchant the operator has set up with a collector
 * (`merchants.collection_partner`) - the warning names that company to the
 * debtor, so it must never appear for anyone without a contract.
 * Messages are `(t) => string`, resolved at render, never stored translated.
 */
type Plan = { payers: number; invoices: number; total: string; with_email: number; with_phone: number; unreachable: number };
type Status = {
  partner: string | null; warnings: number; sent: number; email_waiting: number; sms_waiting: number;
  email_failed: number; sms_failed: number; not_sent: number; next_ready_at: string | null;
  ready_payers: number; ready_invoices: number; ready_total: string; handed: number; sms_configured: boolean;
  // Absent while the backend is one deploy behind.
  direct_payments?: DirectPayment[];
};
type DirectPayment = {
  id: string; invoice_number: string | null; payer_name: string | null;
  amount: string; currency: string; paid_on: string | null; deadline: string;
};
type Offer = { key: string; name: string; requested_at: string | null; plan: Plan };
type Msg = { ok: boolean; text: (t: Dict) => string };

const PARTNER_NAME: Record<string, string> = { julianus: 'UAB „Julianus Inkaso“' };

export default function CollectionCard({ onChange }: { onChange: () => void }) {
  const { t } = useLang();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<null | 'prepare' | 'email' | 'sms' | 'download' | 'handed' | 'paid'>(null);
  const [confirm, setConfirm] = useState<null | 'email' | 'sms' | 'handed'>(null);
  const [progress, setProgress] = useState<{ sent: number; remaining: number } | null>(null);
  const [downloadedIds, setDownloadedIds] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [consent, setConsent] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/merchant/collection', { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (!d?.enabled) { setOffer(d?.offer ?? null); return; }
      setPlan(d.plan);
      setStatus(d.status);
    } catch { /* no card rather than a broken one */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  // No collector yet: offer the introduction, but only where it means
  // something - the merchant has overdue invoices, or already asked.
  if ((!plan || !status) && offer && (offer.requested_at || offer.plan.payers > 0)) {
    const name = PARTNER_NAME[offer.key] ?? offer.name;
    const asked = offer.requested_at;
    const request = async () => {
      setBusy('prepare');
      setMsg(null);
      try {
        const r = await fetch('/api/merchant/collection/request', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: true }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok || !d?.requested_at) {
          console.error('[collection] request', r.status, d?.error ?? d?.detail);
          setMsg({ ok: false, text: tt => tt.collection.error });
          return;
        }
        setOffer({ ...offer, requested_at: d.requested_at });
      } finally {
        setBusy(null);
      }
    };
    return (
      <div className="hb-card">
        <h2 className="hb-card-title">{t.collection.offerTitle(name)}</h2>
        <p className="hb-card-sub">{t.collection.offerSub(name)}</p>
        {offer.plan.payers > 0 && (
          <p className="hb-note">{t.collection.offerOverdue(offer.plan.payers, offer.plan.invoices, offer.plan.total)}</p>
        )}
        {asked ? (
          <p className="hb-msg ok">{t.collection.offerDone(name, new Date(asked).toLocaleDateString(t.locale))}</p>
        ) : (
          <>
            <label className="hb-note" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
              <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} style={{ marginTop: 3 }} />
              <span>{t.collection.offerConsent(name)}</span>
            </label>
            <button type="button" className="hb-btn primary" style={{ marginTop: 12 }}
              onClick={request} disabled={!consent || !!busy}>
              {busy ? t.collection.offerSending : t.collection.offerButton}
            </button>
          </>
        )}
        {msg && <p className={`hb-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text(t)}</p>}
      </div>
    );
  }
  if (!plan || !status) return null;
  const partner = PARTNER_NAME[status.partner ?? ''] ?? (status.partner ?? '');

  async function post(action: string, body: Record<string, unknown>) {
    const r = await fetch(`/api/merchant/collection/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) console.error('[collection]', action, r.status, d?.error ?? d?.detail);
    return r.ok ? d : null;
  }

  async function prepare() {
    setBusy('prepare');
    setMsg(null);
    try {
      const d = await post('prepare', {});
      if (!d) { setMsg({ ok: false, text: tt => tt.collection.error }); return; }
      setStatus(d.status);
      setMsg({ ok: true, text: tt => tt.collection.prepared(d.created) });
      await load();
      onChange();
    } finally {
      setBusy(null);
    }
  }

  async function send(channel: 'email' | 'sms', retry = false) {
    setConfirm(null);
    setBusy(channel);
    setMsg(null);
    let sent = 0;
    try {
      for (let i = 0; i < 200; i++) {
        const d = await post(channel === 'sms' ? 'send-sms' : 'send', { limit: 10, retry_failed: retry && i === 0 });
        if (!d) {
          setMsg({ ok: false, text: tt => `${tt.collection.sentDone(sent)} ${tt.collection.error}` });
          break;
        }
        sent += d.sent;
        setStatus(d.status);
        setProgress({ sent, remaining: d.remaining });
        if (d.stopped === 'rate_limited') {
          setMsg({ ok: false, text: tt => `${tt.collection.sentDone(sent)} ${tt.collection.rateLimited}` });
          break;
        }
        if (!d.remaining || d.sent === 0) {
          setMsg({ ok: true, text: tt => tt.collection.sentDone(sent) });
          break;
        }
      }
    } catch {
      setMsg({ ok: false, text: tt => `${tt.collection.sentDone(sent)} ${tt.collection.error}` });
    } finally {
      setBusy(null);
      setProgress(null);
      onChange();
    }
  }

  async function download(kind: 'handover' | 'evidence') {
    setBusy('download');
    setMsg(null);
    try {
      const r = await fetch(`/api/merchant/collection/export?kind=${kind}`, { cache: 'no-store' });
      if (!r.ok) { setMsg({ ok: false, text: tt => tt.collection.error }); return; }
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') ?? '')?.[1] ?? 'skolos.csv';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
      if (kind === 'handover') {
        const ids = (r.headers.get('X-Warning-Ids') ?? '').split(',').filter(Boolean);
        const lines = Number(r.headers.get('X-Line-Count') ?? 0);
        setDownloadedIds(ids);
        setMsg({ ok: true, text: tt => tt.collection.downloaded(lines) });
      }
    } catch {
      setMsg({ ok: false, text: tt => tt.collection.error });
    } finally {
      setBusy(null);
    }
  }

  async function markHanded() {
    setConfirm(null);
    if (!downloadedIds?.length) return;
    setBusy('handed');
    setMsg(null);
    try {
      const d = await post('handed', { warning_ids: downloadedIds });
      if (!d) { setMsg({ ok: false, text: tt => tt.collection.error }); return; }
      setStatus(d.status);
      setDownloadedIds(null);
      setMsg({ ok: true, text: tt => tt.collection.handedDone(d.warnings, d.invoices) });
      onChange();
    } finally {
      setBusy(null);
    }
  }

  async function resolvePaid(id: string, how: 'reported' | 'collector') {
    setBusy('paid');
    setMsg(null);
    try {
      const d = await post('paid', { invoice_id: id, how });
      if (!d) { setMsg({ ok: false, text: tt => tt.collection.error }); return; }
      setStatus(d.status);
      setMsg({ ok: true, text: tt => tt.collection.paidSaved });
    } catch {
      setMsg({ ok: false, text: tt => tt.collection.error });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="hb-card">
      <h2 className="hb-card-title">{t.collection.title}</h2>
      <p className="hb-card-sub">{t.collection.sub(partner)}</p>

      {/* A contract duty with a deadline, so it comes before everything else. */}
      {(status.direct_payments?.length ?? 0) > 0 && (
        <div style={{ margin: '12px 0 16px' }}>
          <p className="hb-alert-text"><strong>{t.collection.paidTitle(partner)}</strong></p>
          <p className="hb-note">{t.collection.paidSub(partner)}</p>
          {status.direct_payments!.map(p => (
            <div key={p.id} style={{ marginTop: 12 }}>
              <p><strong>{p.invoice_number}</strong> · {p.payer_name ?? '-'} · {p.amount} {p.currency}</p>
              <p className="hb-note">{t.collection.paidLine(p.paid_on ?? '-', p.deadline)}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                <button type="button" className="hb-btn sm" onClick={() => resolvePaid(p.id, 'reported')} disabled={!!busy}>
                  {t.collection.paidReported}
                </button>
                <button type="button" className="hb-btn sm" onClick={() => resolvePaid(p.id, 'collector')} disabled={!!busy}>
                  {t.collection.paidFromCollector(partner)}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="hb-note">{t.collection.plan(plan.payers, plan.invoices, plan.total)}</p>
      {plan.payers > 0 && (
        <p className="hb-note">{t.collection.reach(plan.with_email, plan.with_phone, plan.unreachable)}</p>
      )}
      {status.warnings > 0 && <p className="hb-note">{t.collection.status(status.sent, status.handed)}</p>}
      {status.next_ready_at && status.ready_payers === 0 && (
        <p className="hb-note">{t.collection.nextReady(status.next_ready_at)}</p>
      )}
      {status.email_waiting + status.sms_waiting > 0 && status.sms_waiting > 0 && !status.sms_configured && (
        <p className="hb-note">{t.collection.smsNotConfigured}</p>
      )}
      {(status.email_failed > 0 || status.sms_failed > 0) && (
        <p className="hb-msg err">{t.collection.failed(status.email_failed, status.sms_failed)}</p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        {plan.payers - plan.unreachable > 0 && (
          <button type="button" className="hb-btn primary" onClick={prepare} disabled={!!busy}>
            {busy === 'prepare' ? t.collection.preparing : t.collection.prepare(plan.payers - plan.unreachable)}
          </button>
        )}
        {status.warnings > 0 && !confirm && (
          <>
            {status.email_waiting > 0 && (
              <button type="button" className="hb-btn primary" onClick={() => setConfirm('email')} disabled={!!busy}>
                {t.collection.sendEmail(status.email_waiting)}
              </button>
            )}
            {status.sms_waiting > 0 && (
              <button type="button" className="hb-btn primary" onClick={() => setConfirm('sms')}
                disabled={!!busy || !status.sms_configured}>
                {t.collection.sendSms(status.sms_waiting)}
              </button>
            )}
            {status.email_failed > 0 && (
              <button type="button" className="hb-btn" onClick={() => send('email', true)} disabled={!!busy}>
                {t.collection.retryEmail}
              </button>
            )}
            {status.sms_failed > 0 && (
              <button type="button" className="hb-btn" onClick={() => send('sms', true)} disabled={!!busy}>
                {t.collection.retrySms}
              </button>
            )}
          </>
        )}
      </div>

      {confirm && confirm !== 'handed' && (
        <div style={{ marginTop: 12 }}>
          <p className="hb-alert-text">
            {confirm === 'email' ? t.collection.confirmEmail(status.email_waiting) : t.collection.confirmSms(status.sms_waiting)}
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="hb-btn primary" onClick={() => send(confirm)}>{t.collection.confirm}</button>
            <button type="button" className="hb-btn" onClick={() => setConfirm(null)}>{t.collection.cancel}</button>
          </div>
        </div>
      )}
      {busy && (busy === 'email' || busy === 'sms') && progress && (
        <p className="hb-note">{t.collection.sending(progress.sent, progress.remaining)}</p>
      )}

      {status.ready_payers > 0 && (
        <div style={{ marginTop: 16 }}>
          <p className="hb-note"><strong>{t.collection.ready(status.ready_payers, status.ready_invoices, status.ready_total)}</strong></p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <button type="button" className={downloadedIds ? 'hb-btn' : 'hb-btn primary'}
              onClick={() => download('handover')} disabled={!!busy}>
              {t.collection.download}
            </button>
            {downloadedIds && downloadedIds.length > 0 && confirm !== 'handed' && (
              <button type="button" className="hb-btn primary" onClick={() => setConfirm('handed')} disabled={!!busy}>
                {t.collection.markHanded}
              </button>
            )}
          </div>
          {confirm === 'handed' && (
            <div style={{ marginTop: 12 }}>
              <p className="hb-alert-text">{t.collection.confirmHanded}</p>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="hb-btn primary" onClick={markHanded}>{t.collection.confirm}</button>
                <button type="button" className="hb-btn" onClick={() => setConfirm(null)}>{t.collection.cancel}</button>
              </div>
            </div>
          )}
        </div>
      )}

      {status.sent > 0 && (
        <p style={{ marginTop: 12 }}>
          <button type="button" className="hb-btn" onClick={() => download('evidence')} disabled={!!busy}>
            {t.collection.evidence}
          </button>
        </p>
      )}
      {msg && <p className={`hb-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text(t)}</p>}
    </div>
  );
}
