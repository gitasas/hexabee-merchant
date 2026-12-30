'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useLang } from '../../../../i18n';

type Data = {
  address: string;
  connections: { id: string; client_name: string; email: string; last_used_at: string | null }[];
  drafts: { id: string; name: string; amount_cents: number; status: string; list: string | null }[];
};

export default function AiSettingsPage() {
  const { t } = useLang();
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState<'load' | 'disconnect' | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/merchant/ai/connections');
      if (!r.ok) throw new Error(String(r.status));
      setData(await r.json());
    } catch { setFailed('load'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function disconnect(id: string) {
    setFailed(null);
    const r = await fetch(`/api/merchant/ai/connections?id=${id}`, { method: 'DELETE' }).catch(() => null);
    if (!r?.ok) setFailed('disconnect');
    load();
  }

  return (
    <>
      <div className="hb-page-head"><div>
        <h1 className="hb-title">{t.ai.nav}</h1>
        <p className="hb-sub">{t.ai.sub}</p>
      </div></div>
      {failed && <p role="alert" style={{ color: '#a3231a' }}>{failed === 'load' ? t.ai.loadFailed : t.ai.disconnectFailed}</p>}

      {data && data.drafts.length > 0 && (
        <div className="hb-card">
          <p className="hb-subsection-label">{t.ai.waiting}</p>
          {[...new Set(data.drafts.flatMap(d => (d.list ? [d.list] : [])))].map(id => {
            const rows = data.drafts.filter(d => d.list === id);
            return (
              <p key={id} style={{ margin: '8px 0' }}>
                <Link href={`/merchant/ai/list/${id}`}>{t.ai.listOf(rows.length)} - {(rows.reduce((s, d) => s + d.amount_cents, 0) / 100).toFixed(2)} EUR</Link>
              </p>
            );
          })}
          {data.drafts.filter(d => !d.list).map(d => (
            <p key={d.id} style={{ margin: '8px 0' }}>
              <Link href={`/merchant/ai/${d.id}`}>{d.name} - {(d.amount_cents / 100).toFixed(2)} EUR</Link>
            </p>
          ))}
        </div>
      )}

      {data && (
        <div className="hb-card">
          <p className="hb-subsection-label">{t.ai.addressTitle}</p>
          <p className="hb-card-sub">{t.ai.addressSub}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input className="hb-input" readOnly value={data.address} aria-label={t.ai.addressTitle} style={{ flex: 1, minWidth: 220 }} />
            <button type="button" className="hb-btn" onClick={() => {
              navigator.clipboard.writeText(data.address).then(() => setCopied(true), () => {});
            }}>{copied ? t.ai.copied : t.ai.copy}</button>
          </div>
          <div className="hb-subsection">
            <p className="hb-subsection-label">{t.ai.whereTitle}</p>
            <List items={[t.ai.whereClaude, t.ai.whereChatgpt, t.ai.whereGemini, t.ai.whereMuse]} />
          </div>
          <div className="hb-subsection">
            <p className="hb-subsection-label">{t.ai.canTitle}</p><List items={t.ai.can} />
          </div>
          <div className="hb-subsection">
            <p className="hb-subsection-label">{t.ai.cannotTitle}</p><List items={t.ai.cannot} />
            <p className="hb-note" style={{ marginTop: 12 }}>{t.ai.privacy}</p>
          </div>
        </div>
      )}

      {data && (
        <div className="hb-card">
          <p className="hb-subsection-label">{t.ai.connected}</p>
          {!data.connections.length && <p className="hb-note">{t.ai.none}</p>}
          {data.connections.map(c => (
            <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '8px 0' }}>
              <span>
                <strong>{c.client_name}</strong><br />
                <span className="hb-note">{c.email}, {c.last_used_at
                  ? t.ai.lastUsed(new Date(c.last_used_at).toLocaleDateString(t.locale)) : t.ai.neverUsed}</span>
              </span>
              <button type="button" className="hb-btn sm" onClick={() => disconnect(c.id)}>{t.ai.disconnect}</button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function List({ items }: { items: readonly string[] }) {
  return <ul style={{ margin: '6px 0 0', paddingLeft: 20 }}>{items.map(x => <li key={x} style={{ margin: '4px 0' }}>{x}</li>)}</ul>;
}
