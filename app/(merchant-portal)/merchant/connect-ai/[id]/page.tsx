'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLang, LangToggle, type Dict } from '../../../i18n';

type Info = { name: string; known: boolean; host: string; email: string; business: string | null };

/** "Allow Claude to see your invoices?" - the only place access is given. */
export default function ConnectAiPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLang();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<((t: Dict) => string) | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/merchant/ai/connect/${id}`)
      .then(async r => {
        if (r.ok) setInfo(await r.json());
        else setError(() => (d: Dict) => (r.status === 404 ? d.ai.connectExpired : d.ai.connectFailed));
      })
      .catch(() => setError(() => (d: Dict) => d.ai.connectFailed));
  }, [id]);

  async function answer(allow: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/merchant/ai/connect/${id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ allow }),
      });
      const d = await r.json();
      if (r.ok && d.to) { window.location.href = d.to; return; }
      setError(() => (x: Dict) => (r.status === 404 ? x.ai.connectExpired : d.error === 'not_yours' ? x.ai.connectNotYours : x.ai.connectFailed));
    } catch {
      setError(() => (x: Dict) => x.ai.connectFailed);
    }
    setBusy(false);
  }

  return (
    <main className="hb" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div className="hb-card" style={{ maxWidth: 480, width: '100%' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <img src="/hexabee-logo.svg" alt="HexaBee" style={{ height: 48 }} />
          <LangToggle />
        </div>
        {info && (
          <>
            <h1 className="hb-title" style={{ marginTop: 16 }}>{t.ai.connectTitle(info.name)}</h1>
            <p className="hb-note">{t.ai.connectAs(info.business ?? '-', info.email)}</p>
            {info.known
              ? <p className="hb-note">{t.ai.goesTo(info.host)}</p>
              : <p role="alert" style={{ background: '#fff4e0', color: '#8a5a00', padding: 12, borderRadius: 10 }}>{t.ai.unknownApp(info.name, info.host)}</p>}
            <Lists />
            <p className="hb-note">{t.ai.privacy}</p>
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button className="hb-btn primary" disabled={busy} onClick={() => answer(true)}>{t.ai.allow}</button>
              <button className="hb-btn" disabled={busy} onClick={() => answer(false)}>{t.ai.deny}</button>
            </div>
          </>
        )}
        {error && <p role="alert" style={{ color: '#a3231a', marginTop: 14 }}>{error(t)}</p>}
      </div>
    </main>
  );
}

function Lists() {
  const { t } = useLang();
  return (
    <>
      <p className="hb-subsection-label" style={{ marginTop: 14 }}>{t.ai.canTitle}</p>
      <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{t.ai.can.map(x => <li key={x}>{x}</li>)}</ul>
      <p className="hb-subsection-label" style={{ marginTop: 14 }}>{t.ai.cannotTitle}</p>
      <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{t.ai.cannot.map(x => <li key={x}>{x}</li>)}</ul>
    </>
  );
}
