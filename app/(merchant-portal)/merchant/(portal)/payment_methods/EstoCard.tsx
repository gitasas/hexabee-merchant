'use client';

import { useEffect, useState } from 'react';
import { useLang, type Dict } from '../../../i18n';

type EstoState = {
  available: boolean;
  requested?: boolean;
  notified?: boolean;
  configured?: boolean;
  shopId?: string | null;
  methods?: { key: string | null; name: string | null; schedule_type: string | null; is_test?: boolean }[];
  missing?: string[];
  offerable?: boolean;
};

/**
 * "Mokėti dalimis" with ESTO. Three states, in the order a merchant meets them:
 * ask for it (ESTO is told once), wait and paste the keys ESTO issues (proven
 * before stored), then a switch like every other method.
 *
 * The switch lives in the parent page's enabled_methods, so the same save and
 * revert path applies; this card only decides whether it may be shown.
 */
export default function EstoCard({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useLang();
  const [state, setState] = useState<EstoState | null>(null);
  const [busy, setBusy] = useState(false);
  const [shopId, setShopId] = useState('');
  const [secret, setSecret] = useState('');
  // Messages are resolved at render, never stored as text (portal rule).
  const [msg, setMsg] = useState<{ bad: boolean; text: (t: Dict) => string } | null>(null);

  function load() {
    fetch('/api/merchant/esto')
      .then(r => (r.ok ? r.json() : { available: false }))
      .then(setState)
      .catch(() => setState({ available: false }));
  }
  useEffect(load, []);

  if (!state?.available) return null;

  async function request() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/merchant/esto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request' }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        console.error('[esto] request failed', res.status, data);
        setMsg({ bad: true, text: t => t.common.saveFailed });
      }
      load();
    } finally {
      setBusy(false);
    }
  }

  async function saveKeys(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/merchant/esto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'keys', shopId, secretKey: secret }),
      });
      if (res.ok) {
        setShopId('');
        setSecret('');
        load();
        return;
      }
      const data = await res.json().catch(() => null);
      console.error('[esto] keys refused', res.status, data);
      if (res.status === 403) setMsg({ bad: true, text: t => t.methods.esto.ownerOnly });
      else if (res.status === 502) setMsg({ bad: true, text: t => t.methods.esto.unreachable });
      else if (res.status === 400) setMsg({ bad: true, text: t => t.methods.esto.invalid });
      else setMsg({ bad: true, text: t => t.common.saveFailed });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/merchant/esto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disconnect' }),
      });
      if (res.status === 403) setMsg({ bad: true, text: t => t.methods.esto.ownerOnly });
      else if (!res.ok) setMsg({ bad: true, text: t => t.common.saveFailed });
      else window.location.reload(); // enabled_methods changed server-side
    } finally {
      setBusy(false);
    }
  }

  const e = t.methods.esto;
  const missing = state.missing ?? [];

  return (
    <div className="hb-card">
      <h2 className="hb-card-title">{e.title}</h2>
      <p className="hb-card-sub">{e.sub}</p>

      {state.configured ? (
        <>
          <div className="hb-row">
            <div className="hb-row-main">
              <p className="hb-row-title">{e.title}</p>
              <p className="hb-row-desc">{e.rowSub}</p>
            </div>
            <button
              type="button"
              className={`hb-switch${enabled ? ' on' : ''}`}
              onClick={onToggle}
              role="switch"
              aria-checked={enabled}
              aria-label={`${e.title} - ${enabled ? t.methods.enabled : t.methods.disabled}`}
            />
          </div>
          <p className="hb-note">{e.feeNote}</p>
          <p className="hb-note">
            {e.connected}{state.shopId ? ` (${state.shopId})` : ''}.{' '}
            {state.methods && state.methods.length > 0 && (
              <>
                {e.schedules}
                {state.methods
                  .map(m => `${m.name ?? m.key ?? '?'}${m.is_test ? ` (${e.test})` : ''}`)
                  .join(', ')}
              </>
            )}
          </p>
          <p className={`hb-note${state.offerable ? '' : ' hb-note-warn'}`}>
            {state.offerable ? e.notLiveYet : e.noSchedules}
          </p>
          <button type="button" className="hb-btn" onClick={disconnect} disabled={busy}>
            {e.disconnect}
          </button>
        </>
      ) : (
        <>
          <p className="hb-note">{e.contract}</p>
          <p className="hb-note">{e.feeNote}</p>

          {!state.requested ? (
            missing.length > 0 ? (
              <p className="hb-note hb-note-warn">
                {e.missing}
                {missing.map(f => e.missingFields[f] ?? f).join(', ')}
              </p>
            ) : (
              <button type="button" className="hb-btn primary" onClick={request} disabled={busy}>
                {busy ? e.requesting : e.request}
              </button>
            )
          ) : (
            <>
              <p className={`hb-note${state.notified ? '' : ' hb-note-warn'}`}>
                {state.notified ? e.waiting : e.waitingNotSent}
              </p>
              {!state.notified && (
                <button type="button" className="hb-btn primary" onClick={request} disabled={busy}>
                  {busy ? e.requesting : e.request}
                </button>
              )}
            </>
          )}

          {/* Shown from the start too: a merchant who already holds ESTO keys
              (an existing ESTO customer) should not have to ask first. */}
          <form onSubmit={saveKeys} style={{ display: 'grid', gap: 8, marginTop: 12 }}>
            <input
              className="hb-input"
              placeholder={e.shopId}
              value={shopId}
              autoComplete="off"
              onChange={ev => setShopId(ev.target.value)}
              required
            />
            <input
              className="hb-input"
              type="password"
              placeholder={e.secret}
              value={secret}
              autoComplete="new-password"
              onChange={ev => setSecret(ev.target.value)}
              required
            />
            <div>
              <button type="submit" className={`hb-btn${state.requested ? ' primary' : ''}`} disabled={busy}>
                {busy ? e.checking : e.saveKeys}
              </button>
            </div>
          </form>
        </>
      )}

      {msg && <p className={`hb-note${msg.bad ? ' hb-note-warn' : ''}`}>{msg.text(t)}</p>}
    </div>
  );
}
