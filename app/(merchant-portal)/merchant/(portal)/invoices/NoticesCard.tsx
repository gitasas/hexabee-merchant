'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLang, type Dict } from '../../../i18n';

/**
 * Payment notices for earlier periods (hexabee-backend/app/notices.py).
 *
 * The current period goes out as ordinary invoices, through the batch card.
 * Older unpaid invoices are collected here into one notice per payer - grouped
 * by the buyer's code in the merchant's accounting - and sent by email and by
 * SMS. The payer ticks what they pay and pays it in one payment.
 *
 * Shown only when there is something to collect or something already built,
 * so a merchant whose invoices carry no buyer code never meets this card.
 * Messages are `(t) => string`, resolved at render, never stored translated.
 */
type Plan = {
  before: string; payers: number; invoices: number; unattached: number; total: string;
  with_email: number; with_phone: number; unreachable: number;
  skipped_no_code: number; skipped_no_date: number;
};
type Status = {
  notices: number; open: number; emailed: number; texted: number; reminded?: number;
  email_waiting: number; sms_waiting: number; email_failed: number; sms_failed: number;
  invoices: number; sample_url: string | null; sms_configured?: boolean;
};
type Msg = { ok: boolean; text: (t: Dict) => string };

export default function NoticesCard({ onChange }: { onChange: () => void }) {
  const { t } = useLang();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [before, setBefore] = useState('');
  const [busy, setBusy] = useState<null | 'build' | 'email' | 'sms'>(null);
  const [confirm, setConfirm] = useState<null | 'email' | 'sms'>(null);
  const [progress, setProgress] = useState<{ sent: number; remaining: number } | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);

  const load = useCallback(async (cutoff?: string) => {
    try {
      const q = cutoff ? `?before=${encodeURIComponent(cutoff)}` : '';
      const r = await fetch(`/api/merchant/notices${q}`, { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (!d?.available) return;
      setPlan(d.plan);
      setStatus(d.status);
      if (!cutoff) setBefore(d.plan.before);
    } catch { /* no card rather than a broken one */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!plan || !status || (plan.invoices === 0 && status.notices === 0)) return null;

  async function build() {
    setBusy('build');
    setMsg(null);
    try {
      const r = await fetch('/api/merchant/notices/build', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ before }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d) {
        console.error('[notices] build failed', r.status, d?.error ?? d?.detail);
        setMsg({ ok: false, text: tt => tt.notices.error });
        return;
      }
      setStatus(d.status);
      setMsg({ ok: true, text: tt => tt.notices.built(d.status.notices, d.status.invoices) });
      await load(before);
      onChange();
    } catch {
      setMsg({ ok: false, text: tt => tt.notices.error });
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
      // Chunks of ten until a pass sends nothing: a notice that fails leaves
      // the queue with its reason, so this always ends.
      for (let i = 0; i < 200; i++) {
        const r = await fetch(`/api/merchant/notices/${channel === 'sms' ? 'send-sms' : 'send'}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 10, retry_failed: retry && i === 0 }),
        });
        const d = await r.json().catch(() => null);
        if (!r.ok || !d) {
          console.error('[notices] send failed', r.status, d?.error ?? d?.detail);
          setMsg({ ok: false, text: tt => `${tt.notices.sentDone(sent)} ${tt.notices.error}` });
          break;
        }
        sent += d.sent;
        setStatus(d.status);
        setProgress({ sent, remaining: d.remaining });
        if (d.stopped === 'rate_limited') {
          setMsg({ ok: false, text: tt => `${tt.notices.sentDone(sent)} ${tt.notices.rateLimited}` });
          break;
        }
        if (!d.remaining || d.sent === 0) {
          setMsg({ ok: true, text: tt => tt.notices.sentDone(sent) });
          break;
        }
      }
    } catch {
      setMsg({ ok: false, text: tt => `${tt.notices.sentDone(sent)} ${tt.notices.error}` });
    } finally {
      setBusy(null);
      setProgress(null);
      onChange();
    }
  }

  const unattached = plan.unattached;

  return (
    <div className="hb-card">
      <h2 className="hb-card-title">{t.notices.title}</h2>
      <p className="hb-card-sub">{t.notices.sub}</p>

      <label className="hb-note" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0' }}>
        {t.notices.before}
        <input
          type="date"
          className="hb-input"
          style={{ maxWidth: 170 }}
          value={before}
          onChange={e => { setBefore(e.target.value); if (e.target.value) load(e.target.value); }}
          disabled={!!busy}
        />
      </label>

      <p className="hb-note">{t.notices.plan(plan.payers, plan.invoices, plan.total)}</p>
      <p className="hb-note">{t.notices.reach(plan.with_email, plan.with_phone, plan.unreachable)}</p>
      {(plan.skipped_no_code > 0 || plan.skipped_no_date > 0) && (
        <p className="hb-msg err">{t.notices.skipped(plan.skipped_no_code, plan.skipped_no_date)}</p>
      )}

      {status.notices > 0 && (
        <p className="hb-note" style={{ marginTop: 8 }}>
          {t.notices.status(status.notices, status.open, status.emailed, status.texted, status.reminded ?? 0)}
          {status.sample_url && (
            <>{' '}<a href={status.sample_url} target="_blank" rel="noreferrer">{t.notices.sample}</a></>
          )}
        </p>
      )}
      {status.notices > 0 && <p className="hb-note">{t.notices.remindersNote}</p>}
      {status.notices > 0 && status.sms_waiting > 0 && status.sms_configured === false && (
        <p className="hb-note">{t.notices.smsNotConfigured}</p>
      )}
      {(status.email_failed > 0 || status.sms_failed > 0) && (
        <p className="hb-msg err">{t.notices.failed(status.email_failed, status.sms_failed)}</p>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        {(status.notices === 0 || unattached > 0) && (
          <button type="button" className="hb-btn primary" onClick={build} disabled={!!busy || plan.invoices === 0}>
            {busy === 'build' ? t.notices.building : status.notices === 0 ? t.notices.build : t.notices.rebuild(unattached)}
          </button>
        )}
        {status.notices > 0 && !confirm && (
          <>
            <button type="button" className="hb-btn primary" onClick={() => setConfirm('email')}
              disabled={!!busy || status.email_waiting === 0}>
              {t.notices.sendEmail(status.email_waiting)}
            </button>
            <button type="button" className="hb-btn primary" onClick={() => setConfirm('sms')}
              disabled={!!busy || status.sms_waiting === 0 || status.sms_configured === false}>
              {t.notices.sendSms(status.sms_waiting)}
            </button>
            {status.email_failed > 0 && (
              <button type="button" className="hb-btn" onClick={() => send('email', true)} disabled={!!busy}>
                {t.notices.retryEmail}
              </button>
            )}
            {status.sms_failed > 0 && (
              <button type="button" className="hb-btn" onClick={() => send('sms', true)} disabled={!!busy}>
                {t.notices.retrySms}
              </button>
            )}
          </>
        )}
      </div>

      {confirm && (
        <div style={{ marginTop: 12 }}>
          <p className="hb-alert-text">
            {confirm === 'email' ? t.notices.confirmEmail(status.email_waiting) : t.notices.confirmSms(status.sms_waiting)}
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="hb-btn primary" onClick={() => send(confirm)}>{t.notices.confirm}</button>
            <button type="button" className="hb-btn" onClick={() => setConfirm(null)}>{t.notices.cancel}</button>
          </div>
        </div>
      )}

      {busy && busy !== 'build' && progress && (
        <p className="hb-note">{t.notices.sending(progress.sent, progress.remaining)}</p>
      )}
      {msg && <p className={`hb-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text(t)}</p>}
    </div>
  );
}
