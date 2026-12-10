/**
 * Emails a buyer their tickets once the payment is confirmed (2026-12-10).
 * The phone layout is attached; the email links to the receipt for the A4
 * one. Sent by the Python backend, which owns the mail account and the
 * staging recipient guard (REMINDER_ALLOWED_EMAILS).
 *
 * Exactly once per payment: the first ticket's `emailed_at` is claimed before
 * sending and released if the send fails, so a webhook redelivery cannot mail
 * the same tickets twice.
 */
import { query } from '@/lib/db';
import { loadTicketBundle } from '@/lib/tickets';
import { renderTicketsPdf } from '@/lib/ticket-pdf';

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function when(iso: string | null, lang: 'lt' | 'en'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'lt' ? 'lt-LT' : 'en-GB', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit',
    hour12: false, timeZone: 'Europe/Vilnius',
  }).format(d);
}

export async function sendTicketsEmail(paymentId: string): Promise<'sent' | 'skipped' | 'failed'> {
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!base || !token) return 'skipped';
  const b = await loadTicketBundle(paymentId);
  if (!b || !b.buyerEmail) return 'skipped';

  const claimed = await query<{ id: string }>(
    `UPDATE merchant_tickets SET emailed_at = NOW()
      WHERE payment_id = $1 AND seq = 1 AND emailed_at IS NULL RETURNING id`,
    [paymentId]
  );
  if (!claimed.length) return 'skipped';

  try {
    const pdf = await renderTicketsPdf(b, 'phone');
    const lt = b.lang === 'lt';
    const checkout = (process.env.NEXT_PUBLIC_CHECKOUT_URL || 'https://checkout.hexabee.buzz').replace(/\/$/, '');
    const receipt = `${checkout}/payment-success?payment_id=${paymentId}`;
    const printUrl = `${checkout}/api/payment/tickets/${paymentId}?layout=print`;
    const w = when(b.startsAt, b.lang);
    const n = b.tickets.length;
    const lines = lt
      ? [
          `Ačiū už pirkimą! Jūsų ${n === 1 ? 'bilietas' : `bilietai (${n})`} prisegti prie šio laiško.`,
          [b.event, w, b.venue].filter(Boolean).join(', '),
          'Prie įėjimo parodykite QR kodą telefone arba atspausdintą. Kiekvienas bilietas galioja vienam žmogui.',
        ]
      : [
          `Thank you for your purchase! Your ${n === 1 ? 'ticket is' : `${n} tickets are`} attached.`,
          [b.event, w, b.venue].filter(Boolean).join(', '),
          'Show the QR code at the entrance, on your phone or printed. Each ticket admits one person.',
        ];
    const printLabel = lt ? 'Atsisiųsti spausdinimui (A4)' : 'Download for printing (A4)';
    const receiptLabel = lt ? 'Mokėjimo kvitas' : 'Payment receipt';
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1a1a2e">
${lines.map(l => `<p>${esc(l)}</p>`).join('\n')}
<p><a href="${printUrl}">${printLabel}</a> &nbsp;|&nbsp; <a href="${receipt}">${receiptLabel}</a></p>
<p style="color:#888;font-size:12px">${esc(b.merchantName)}</p></div>`;
    const text = [...lines, `${printLabel}: ${printUrl}`, `${receiptLabel}: ${receipt}`, b.merchantName].join('\n\n');

    const res = await fetch(`${base}/api/plugin/tickets/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': token },
      body: JSON.stringify({
        merchant_id: b.merchantId,
        to: b.buyerEmail,
        lang: b.lang,
        subject: lt ? `Jūsų bilietai: ${b.event}` : `Your tickets: ${b.event}`,
        html, text,
        attachments: [{ filename: lt ? 'bilietai.pdf' : 'tickets.pdf', content_b64: Buffer.from(pdf).toString('base64') }],
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) throw new Error(`send ${res.status} ${body.held ? 'held by guard' : ''}`);
    return 'sent';
  } catch (err) {
    await query('UPDATE merchant_tickets SET emailed_at = NULL WHERE payment_id = $1 AND seq = 1', [paymentId]).catch(() => {});
    console.error('[tickets] email failed', paymentId, String(err));
    return 'failed';
  }
}
