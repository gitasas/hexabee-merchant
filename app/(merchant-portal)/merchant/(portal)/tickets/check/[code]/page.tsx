'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLang } from '../../../../../i18n';

type Ticket = {
  seq: number; total: number; holder_name: string | null; checked_in_at: string | null;
  reference: string | null; payment_link_short_id: string | null;
};
type State =
  | { kind: 'checking' }
  | { kind: 'ok' | 'already' | 'undone'; ticket: Ticket }
  | { kind: 'not_found' }
  | { kind: 'failed' };

/**
 * Opened by scanning a ticket's QR with the organiser's phone. Marks the
 * ticket on arrival - one scan, one answer, as fast as a door needs - and
 * offers an undo for a mistaken scan.
 */
export default function TicketCheckPage() {
  const { code } = useParams<{ code: string }>();
  const { t, lang } = useLang();
  const [st, setSt] = useState<State>({ kind: 'checking' });

  const check = useCallback(async () => {
    setSt({ kind: 'checking' });
    try {
      const r = await fetch('/api/merchant/tickets/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      const d = await r.json();
      if (!r.ok) return setSt({ kind: 'failed' });
      if (d.status === 'ok' || d.status === 'already') setSt({ kind: d.status, ticket: d.ticket });
      else setSt({ kind: 'not_found' });
    } catch {
      setSt({ kind: 'failed' });
    }
  }, [code]);

  useEffect(() => { check(); }, [check]);

  const undo = async () => {
    const r = await fetch(`/api/merchant/tickets/check?code=${encodeURIComponent(code)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.status === 'undone') setSt({ kind: 'undone', ticket: d.ticket });
    else setSt({ kind: 'failed' });
  };

  const time = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(lang === 'lt' ? 'lt-LT' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '';

  const banner = (() => {
    switch (st.kind) {
      case 'checking': return { bg: '#f3f3f5', fg: '#555', text: t.ticketCheck.checking, icon: '…' };
      case 'ok': return { bg: '#e6f6ea', fg: '#17692f', text: t.ticketCheck.ok, icon: '✓' };
      case 'undone': return { bg: '#eef2ff', fg: '#3446a0', text: t.ticketCheck.undone, icon: '↺' };
      case 'already': return { bg: '#fdecea', fg: '#a3231a', text: t.ticketCheck.already, icon: '!' };
      case 'not_found': return { bg: '#fdecea', fg: '#a3231a', text: t.ticketCheck.notFound, icon: '✕' };
      default: return { bg: '#fff4e0', fg: '#8a5a00', text: t.ticketCheck.failed, icon: '!' };
    }
  })();

  const ticket = 'ticket' in st ? st.ticket : null;

  return (
    <div style={{ maxWidth: 520, margin: '0 auto', padding: '8px 0 40px' }}>
      <h1 style={{ fontSize: 20, margin: '0 0 16px' }}>{t.ticketCheck.title}</h1>
      <div style={{ background: banner.bg, color: banner.fg, borderRadius: 16, padding: '28px 20px', textAlign: 'center' }}>
        <div style={{ fontSize: 56, fontWeight: 800, lineHeight: 1 }}>{banner.icon}</div>
        <div style={{ fontSize: 24, fontWeight: 800, marginTop: 10 }}>{banner.text}</div>
        {st.kind === 'already' && ticket?.checked_in_at && (
          <div style={{ marginTop: 6 }}>{t.ticketCheck.alreadyAt(time(ticket.checked_in_at))}</div>
        )}
        {st.kind === 'not_found' && <div style={{ marginTop: 6 }}>{t.ticketCheck.notFoundBody}</div>}
      </div>

      {ticket && (
        <div className="hb-card" style={{ marginTop: 16, padding: 16 }}>
          <Row k={t.ticketCheck.holder} v={ticket.holder_name || '-'} big />
          <Row k={t.ticketCheck.event} v={ticket.reference || '-'} />
          <Row k={t.ticketCheck.ticket} v={`${ticket.seq} / ${ticket.total}`} />
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
        {st.kind === 'ok' && <button className="hb-btn" onClick={undo}>{t.ticketCheck.undo}</button>}
        {st.kind === 'failed' && <button className="hb-btn primary" onClick={check}>↻</button>}
        {ticket?.payment_link_short_id && (
          <a className="hb-btn primary" href={`/merchant/tickets/scan?link=${ticket.payment_link_short_id}`}>📷 {t.ticketCheck.openScanner}</a>
        )}
        {ticket?.payment_link_short_id && (
          <a className="hb-btn" href={`/merchant/payment-links/${ticket.payment_link_short_id}`}>{t.ticketCheck.list}</a>
        )}
      </div>
      <p style={{ color: '#888', fontSize: 13, marginTop: 18 }}>{t.ticketCheck.scanNext}</p>
    </div>
  );
}

function Row({ k, v, big }: { k: string; v: string; big?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0' }}>
      <span style={{ color: '#888' }}>{k}</span>
      <strong style={{ fontSize: big ? 18 : 15, textAlign: 'right' }}>{v}</strong>
    </div>
  );
}
