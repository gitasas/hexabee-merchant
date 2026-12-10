'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLang } from '../../../../i18n';

/**
 * The door scanner (2026-12-10). One screen for a whole evening: the camera
 * stays on and every QR it reads is checked and marked through the same
 * /api/merchant/tickets/check the single-ticket page uses. `?link=<short_id>`
 * scopes it to one event, so a ticket for another event is refused rather
 * than marked.
 *
 * Decoding: the browser's own BarcodeDetector where it exists (Chrome on
 * Android), jsQR otherwise - iPhone Safari has no BarcodeDetector.
 */

type Ticket = { seq: number; total: number; holder_name: string | null; checked_in_at: string | null; reference: string | null };
type Result = { code: string; status: 'ok' | 'already' | 'not_found' | 'other_event' | 'failed'; ticket?: Ticket; at: number };

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

/** A ticket QR carries the check URL; a typed code is bare. Either gives the code. */
function codeFrom(text: string): string | null {
  const m = text.match(/\/tickets\/check\/([A-Za-z0-9-]{8,40})/);
  const raw = (m ? m[1] : text).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z0-9]{8,32}$/.test(raw) ? raw : null;
}

function ScanScreen() {
  const { t, lang } = useLang();
  const link = useSearchParams().get('link');
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const busyRef = useRef(false);
  const lastRef = useRef<{ code: string; at: number } | null>(null);
  const [on, setOn] = useState(false);
  const [denied, setDenied] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [manual, setManual] = useState('');

  const check = useCallback(async (code: string) => {
    // The same QR stays in front of the camera for a second or two; reading it
    // again would turn a green "admitted" into a red "already used".
    const now = Date.now();
    if (lastRef.current && lastRef.current.code === code && now - lastRef.current.at < 4000) return;
    lastRef.current = { code, at: now };
    busyRef.current = true;
    let r: Result;
    try {
      const res = await fetch('/api/merchant/tickets/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, link }),
      });
      const d = await res.json().catch(() => ({}));
      r = res.ok && d.status ? { code, status: d.status, ticket: d.ticket, at: now } : { code, status: 'failed', at: now };
    } catch {
      r = { code, status: 'failed', at: now };
    }
    if (navigator.vibrate) navigator.vibrate(r.status === 'ok' ? 80 : [80, 60, 80]);
    setResults(prev => [r, ...prev].slice(0, 12));
    busyRef.current = false;
  }, [link]);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach(tr => tr.stop());
    streamRef.current = null;
    setOn(false);
  }, []);

  useEffect(() => stop, [stop]);

  const start = async () => {
    setDenied(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      streamRef.current = stream;
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play();
      setOn(true);

      const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
      const detector: Detector | null = BD ? new BD({ formats: ['qr_code'] }) : null;
      const jsQR = detector ? null : (await import('jsqr')).default;
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

      const tick = async () => {
        if (!streamRef.current) return;
        if (!busyRef.current && v.readyState >= 2 && v.videoWidth) {
          let text: string | null = null;
          try {
            if (detector) {
              text = (await detector.detect(v))[0]?.rawValue ?? null;
            } else if (jsQR) {
              const w = Math.min(640, v.videoWidth), h = Math.round(w * v.videoHeight / v.videoWidth);
              canvas.width = w; canvas.height = h;
              ctx.drawImage(v, 0, 0, w, h);
              text = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null;
            }
          } catch { /* a bad frame is not an error */ }
          const code = text ? codeFrom(text) : null;
          if (code) await check(code);
        }
        setTimeout(tick, 200);
      };
      tick();
    } catch {
      setDenied(true);
      stop();
    }
  };

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    const code = codeFrom(manual);
    if (!code) return;
    lastRef.current = null;
    check(code);
    setManual('');
  };

  const last = results[0];
  const style = (r: Result) =>
    r.status === 'ok' ? { bg: '#e6f6ea', fg: '#17692f', icon: '✓', text: t.ticketCheck.ok }
    : r.status === 'already' ? { bg: '#fdecea', fg: '#a3231a', icon: '!', text: t.ticketCheck.already }
    : r.status === 'other_event' ? { bg: '#fdecea', fg: '#a3231a', icon: '✕', text: t.ticketCheck.otherEvent }
    : r.status === 'not_found' ? { bg: '#fdecea', fg: '#a3231a', icon: '✕', text: t.ticketCheck.notFound }
    : { bg: '#fff4e0', fg: '#8a5a00', icon: '!', text: t.ticketCheck.failed };
  const time = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleTimeString(lang === 'lt' ? 'lt-LT' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  const admitted = results.filter(r => r.status === 'ok').length;

  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: '0 0 40px' }}>
      {link && <a className="hb-backlink" href={`/merchant/payment-links/${link}`}>← {t.ticketCheck.list}</a>}
      <h1 className="hb-title" style={{ marginBottom: 4 }}>{t.ticketCheck.scanTitle}</h1>
      <p className="hb-sub" style={{ marginTop: 0 }}>{t.ticketCheck.scanSub}</p>

      <div style={{ position: 'relative', background: '#111', borderRadius: 16, overflow: 'hidden', aspectRatio: '4 / 3', display: on ? 'block' : 'none' }}>
        <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        <div style={{ position: 'absolute', inset: '18%', border: '3px solid rgba(255,255,255,.8)', borderRadius: 14 }} />
      </div>
      <canvas ref={canvasRef} style={{ display: 'none' }} />

      <div style={{ display: 'flex', gap: 10, margin: '12px 0' }}>
        {on
          ? <button type="button" className="hb-btn" onClick={stop}>{t.ticketCheck.stop}</button>
          : <button type="button" className="hb-btn primary" onClick={start} style={{ fontSize: 17, padding: '14px 22px' }}>📷 {t.ticketCheck.start}</button>}
      </div>
      {denied && <p className="hb-msg err">{t.ticketCheck.cameraDenied}</p>}

      {last && (() => {
        const st = style(last);
        return (
          <div style={{ background: st.bg, color: st.fg, borderRadius: 16, padding: '18px 16px', textAlign: 'center', marginBottom: 12 }}>
            <div style={{ fontSize: 40, fontWeight: 800, lineHeight: 1 }}>{st.icon}</div>
            <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6 }}>{st.text}</div>
            {last.ticket && (
              <div style={{ marginTop: 6, color: '#1a1a2e', fontSize: 16 }}>
                <strong>{last.ticket.holder_name || '-'}</strong> · {t.ticketCheck.ticket} {last.ticket.seq} / {last.ticket.total}
              </div>
            )}
            {last.status === 'already' && last.ticket?.checked_in_at && <div style={{ marginTop: 4 }}>{t.ticketCheck.alreadyAt(time(last.ticket.checked_in_at))}</div>}
            {last.status === 'other_event' && <div style={{ marginTop: 4 }}>{t.ticketCheck.otherEventBody(last.ticket?.reference || '-')}</div>}
          </div>
        );
      })()}

      <form onSubmit={submitManual} className="hb-card" style={{ padding: 14, marginBottom: 12 }}>
        <label style={{ display: 'block', fontSize: 13, color: '#666', marginBottom: 6 }}>{t.ticketCheck.manualLabel}</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="hb-input" value={manual} onChange={e => setManual(e.target.value)} placeholder="XXXX-XXXX-XXXX" autoCapitalize="characters" autoComplete="off" style={{ flex: 1, fontFamily: 'monospace', fontSize: 16 }} />
          <button type="submit" className="hb-btn">{t.ticketCheck.manualBtn}</button>
        </div>
      </form>

      {results.length > 0 && (
        <div className="hb-card" style={{ padding: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t.ticketCheck.recent}: {admitted}</div>
          {results.map(r => {
            const st = style(r);
            return (
              <div key={r.code + r.at} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '5px 0', borderTop: '1px solid #f0f0f0', fontSize: 14 }}>
                <span><span style={{ color: st.fg, fontWeight: 800 }}>{st.icon}</span> {r.ticket?.holder_name || r.code}{r.ticket ? ` · ${r.ticket.seq}/${r.ticket.total}` : ''}</span>
                <span style={{ color: '#888' }}>{new Date(r.at).toLocaleTimeString(lang === 'lt' ? 'lt-LT' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function TicketScanPage() {
  return <Suspense fallback={null}><ScanScreen /></Suspense>;
}
