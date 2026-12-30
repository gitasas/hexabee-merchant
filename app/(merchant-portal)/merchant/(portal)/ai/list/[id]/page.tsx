'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLang, type Dict } from '../../../../../i18n';
import { DRAFT_ERRORS, type Msg } from '../../draft-errors';
import LetterEditor, { type Letters, type LetterValue } from '../../LetterEditor';

type Status = 'pending' | 'working' | 'issued' | 'sent' | 'cancelled' | 'expired';
type Invoice = {
  id: string; status: Status; number: string | null; name: string; email: string; due_date: string; what: string;
  amount_cents: number; purpose: string; repeated: boolean; earlier: string | null;
};
type List = { client: string; letters: Letters; uses_purpose: boolean; invoices: Invoice[] };

const canSend = (s: Status) => s === 'pending' || s === 'issued';
const eur = (c: number) => (c / 100).toFixed(2);
// After these the next invoice would fail the same way.
const STOPS = ['rate_limited', 'not_ready', 'bad_letter'];

/** Several invoices an assistant prepared: one table, one letter, one button. */
export default function AiListPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLang();
  const [d, setD] = useState<List | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [letter, setLetter] = useState<LetterValue | null>(null);
  const [at, setAt] = useState<{ i: number; n: number } | null>(null);
  const [errors, setErrors] = useState<Record<string, Msg>>({});
  const [message, setMessage] = useState<Msg | null>(null);

  const load = useCallback(async (first = false) => {
    try {
      const r = await fetch(`/api/merchant/ai/lists/${id}`);
      if (!r.ok) { setMessage(() => (x: Dict) => (r.status === 404 ? x.ai.listNotFound : x.ai.loadFailed)); return; }
      const data: List = await r.json();
      setD(data);
      setLetter(cur => cur ?? data.letters[0] ?? null);
      // A likely duplicate is left for the person to tick, not to notice.
      if (first) setOff(new Set(data.invoices.filter(x => x.status === 'pending' && (x.repeated || x.earlier)).map(x => x.id)));
    } catch { setMessage(() => (x: Dict) => x.ai.loadFailed); }
  }, [id]);
  useEffect(() => { load(true); }, [load]);

  const open = d?.invoices.filter(x => canSend(x.status)) ?? [];
  const chosen = open.filter(x => !off.has(x.id));

  async function sendAll() {
    if (at || !letter) return;
    const queue = chosen;
    const failed: Record<string, Msg> = {};
    let ok = 0;
    setErrors({});
    setMessage(null);
    for (let i = 0; i < queue.length; i += 1) {
      setAt({ i: i + 1, n: queue.length });
      let error = '';
      try {
        const r = await fetch(`/api/merchant/ai/drafts/${queue[i].id}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send', letter }),
        });
        if (!r.ok) error = (await r.json().catch(() => ({}))).error || 'failed';
      } catch { error = 'failed'; }
      if (error) {
        failed[queue[i].id] = DRAFT_ERRORS[error] ?? (error === 'not_sent' ? (x: Dict) => x.ai.st.issued : (x: Dict) => x.ai.failed);
        if (STOPS.includes(error)) break;
      } else ok += 1;
    }
    setErrors(failed);
    await load();
    setMessage(() => (x: Dict) => x.ai.listResult(ok, queue.length - ok));
    setAt(null);
    window.scrollTo({ top: 0 });
  }

  const toggle = (x: string) => setOff(cur => {
    const next = new Set(cur);
    if (!next.delete(x)) next.add(x);
    return next;
  });

  return (
    <>
      <div className="hb-page-head"><div>
        <h1 className="hb-title">{t.ai.listTitle}</h1>
        {d && <p className="hb-sub">{open.length ? t.ai.listBy(d.client) : t.ai.listDone}</p>}
      </div></div>
      {message && <p role="status" className="hb-msg ok" style={{ marginBottom: 14 }}>{message(t)}</p>}
      {d && (
        <div className="hb-card">
          <div className="hb-table-wrap">
            <table className="hb-table">
              <thead><tr>
                <th></th><th>{t.ai.customer}</th><th>{t.ai.what}</th><th>{t.ai.due}</th><th>{t.ai.amount}</th><th></th>
              </tr></thead>
              <tbody>
                {d.invoices.map(x => (
                  <tr key={x.id}>
                    <td data-label="">
                      {canSend(x.status) && (
                        <input type="checkbox" aria-label={x.name} checked={!off.has(x.id)} disabled={!!at} onChange={() => toggle(x.id)}
                          style={{ width: 18, height: 18, accentColor: 'var(--hb-brand)' }} />
                      )}
                    </td>
                    <td data-label={t.ai.customer}><div>
                      <strong>{x.name}</strong>
                      <div style={{ color: 'var(--muted)', fontSize: 13, overflowWrap: 'anywhere' }}>{x.email}</div>
                      {(x.repeated || x.earlier) && x.status === 'pending' && (
                        <div style={{ color: 'var(--hb-warn)', fontSize: 13 }}>{x.earlier ? t.ai.earlier(x.earlier) : t.ai.repeated}</div>
                      )}
                      {errors[x.id] && <div role="alert" style={{ color: 'var(--hb-err)', fontSize: 13 }}>{errors[x.id](t)}</div>}
                    </div></td>
                    <td data-label={t.ai.what}><div>
                      {x.what}
                      {d.uses_purpose && <div style={{ color: 'var(--muted)', fontSize: 13 }}>{t.ai.purpose}: {x.purpose || t.ai.purposeEmpty.toLowerCase()}</div>}
                    </div></td>
                    <td data-label={t.ai.due} style={{ whiteSpace: 'nowrap' }}>{x.due_date}</td>
                    <td data-label={t.ai.amount} className="hb-num" style={{ whiteSpace: 'nowrap' }}>{eur(x.amount_cents)} EUR</td>
                    <td data-label="">
                      {x.status === 'pending'
                        ? <a className="hb-btn sm" href={`/merchant/ai/${x.id}`} target="_blank" rel="noreferrer">{t.ai.open}</a>
                        : <span className={`hb-badge ${x.status === 'sent' ? 'is-paid' : 'is-pending'}`}>{t.ai.st[x.status]}{x.number ? ` ${x.number}` : ''}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {open.length > 0 && letter && (
            <>
              <LetterEditor letters={d.letters} letter={letter} onChange={setLetter} note={t.ai.listLetterNote} />
              <p style={{ margin: '16px 0 10px', fontWeight: 700 }}>
                {at ? t.ai.sendingOne(at.i, at.n) : t.ai.selected(chosen.length, eur(chosen.reduce((s, x) => s + x.amount_cents, 0)))}
              </p>
              <button className="hb-btn primary" disabled={!!at || !chosen.length || !letter.subject.trim() || !letter.body.trim()} onClick={sendAll}>
                {at ? t.ai.sending : t.ai.sendAll(chosen.length)}
              </button>
            </>
          )}
        </div>
      )}
      {d && !open.length && <a className="hb-btn" href="/merchant/invoices">{t.ai.toInvoices}</a>}
    </>
  );
}
