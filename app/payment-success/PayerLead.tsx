'use client';

import { useState } from 'react';
import { usePayLang } from '../pay/i18n';
import { LEAD_TEXT } from '@/lib/mask-email';

/**
 * The question to a payer who has just paid (Gytis's wording, 2026-12-29).
 * The address we already have is shown masked and used as it is; the field
 * appears only when there is none, or when they ask for another one.
 */
export default function PayerLead({ paymentId, email, asked }: { paymentId: string; email: string | null; asked: boolean }) {
  const { t, lang } = usePayLang();
  const text = LEAD_TEXT[lang === 'lt' ? 'lt' : 'en'];
  const [typing, setTyping] = useState(!email);
  const [typed, setTyped] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'email' | 'failed'>(asked ? 'done' : 'idle');

  async function send() {
    if (typing && !typed.trim()) { setState('email'); return; }
    setState('sending');
    try {
      const res = await fetch('/api/payment/lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_id: paymentId, lang, email: typing ? typed.trim() : '' }),
      });
      setState(res.ok ? 'done' : res.status === 400 ? 'email' : 'failed');
    } catch {
      setState('failed');
    }
  }

  return (
    <>
      <p style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 700 }}>{text.title}</p>
      <p style={{ margin: '0 0 12px', fontSize: 14, color: 'var(--muted)', lineHeight: 1.5 }}>{text.body}</p>
      {state === 'done' ? (
        <p role="status" style={{ margin: '0 0 12px', fontSize: 14, fontWeight: 600 }}>{t.successPage.leadDone}</p>
      ) : (
        <div style={{ marginBottom: 10 }}>
          {typing && (
            <input
              type="email" autoComplete="email" value={typed} aria-label={t.successPage.leadEmail}
              placeholder={t.successPage.leadEmail}
              onChange={e => { setTyped(e.target.value); if (state !== 'idle') setState('idle'); }}
              style={{ width: '100%', boxSizing: 'border-box', padding: 12, marginBottom: 8, borderRadius: 12, border: '1px solid var(--border)', fontSize: 16 }}
            />
          )}
          <button
            type="button" onClick={send} disabled={state === 'sending'}
            style={{ width: '100%', padding: 14, borderRadius: 12, border: 'none', background: 'var(--brand)', color: '#111', fontWeight: 700, fontSize: 15, cursor: 'pointer', opacity: state === 'sending' ? 0.7 : 1 }}
          >
            {text.button}
          </button>
          {!typing && email && (
            <p style={{ margin: '8px 0 0', fontSize: 13, color: 'var(--muted)' }}>
              {t.successPage.leadTo(email)}{' '}
              <button type="button" onClick={() => setTyping(true)}
                style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}>
                {t.successPage.leadOther}
              </button>
            </p>
          )}
          {(state === 'email' || state === 'failed') && (
            <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: '#b45309' }}>
              {state === 'email' ? t.successPage.leadBadEmail : t.successPage.leadFailed}
            </p>
          )}
        </div>
      )}
    </>
  );
}
