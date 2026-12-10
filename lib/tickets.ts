/**
 * Tickets (2026-12-10). One `merchant_tickets` row per ticket, so a payment for
 * three is three rows with three codes. The code is what the QR carries and
 * what the door check marks used; it is random and long enough not to be
 * guessed, because holding it is what entitles someone to walk in.
 *
 * Rows are created lazily by ensureTickets - from the webhook, and again from
 * anywhere a ticket is shown - so a webhook that failed half-way costs
 * nothing: the next viewer creates what is missing.
 */
import { randomBytes, randomUUID } from 'crypto';
import { query, queryOne } from '@/lib/db';

export type TicketRow = {
  id: string;
  seq: number;
  total: number;
  code: string;
  holder_name: string | null;
  checked_in_at: string | null;
};

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I - read aloud at a door

export function newTicketCode(): string {
  const bytes = randomBytes(12);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s; // 12 chars of 32 symbols, ~60 bits
}

/** Shown on the ticket: readable, grouped, the same code the QR carries. */
export function displayCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

/** Where the QR leads: the merchant portal, which needs the organiser's session. */
export function ticketCheckUrl(code: string): string {
  const portal =
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.NEXT_PUBLIC_CHECKOUT_URL || 'https://checkout.hexabee.buzz').replace('://checkout.', '://merchant.').replace('://staging.checkout.', '://staging.merchant.');
  return `${portal.replace(/\/$/, '')}/merchant/tickets/check/${code}`;
}

type PaidTicketPayment = {
  merchant_id: string;
  status: string;
  quantity: number | null;
  buyer_name: string | null;
  payment_link_short_id: string | null;
};

/** The tickets of a paid ticket payment, creating any that are missing. [] otherwise. */
export async function ensureTickets(paymentId: string): Promise<TicketRow[]> {
  const p = await queryOne<PaidTicketPayment>(
    `SELECT merchant_id, status, quantity, buyer_name, payment_link_short_id
       FROM merchant_payments WHERE id = $1`,
    [paymentId]
  );
  if (!p || p.status !== 'paid' || !p.quantity || p.quantity < 1) return [];
  const total = Math.min(p.quantity, 100);
  const existing = await query<TicketRow>(
    `SELECT id, seq, total, code, holder_name, checked_in_at FROM merchant_tickets
      WHERE payment_id = $1 ORDER BY seq`,
    [paymentId]
  );
  if (existing.length >= total) return existing;
  const have = new Set(existing.map(t => t.seq));
  for (let seq = 1; seq <= total; seq++) {
    if (have.has(seq)) continue;
    // ON CONFLICT: the webhook and a receipt viewer may race to create the
    // same ticket; (payment_id, seq) is unique, so the loser simply skips.
    await query(
      `INSERT INTO merchant_tickets (id, merchant_id, payment_id, payment_link_short_id, seq, total, code, holder_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (payment_id, seq) DO NOTHING`,
      [randomUUID(), p.merchant_id, paymentId, p.payment_link_short_id, seq, total, newTicketCode(), p.buyer_name]
    );
  }
  return query<TicketRow>(
    `SELECT id, seq, total, code, holder_name, checked_in_at FROM merchant_tickets
      WHERE payment_id = $1 ORDER BY seq`,
    [paymentId]
  );
}

export type TicketBundle = {
  paymentId: string;
  merchantId: string;
  merchantName: string;
  lang: 'lt' | 'en';
  event: string;
  startsAt: string | null;
  venue: string | null;
  image: { data: Uint8Array; type: string } | null;
  pricePerTicket: number | null;
  currency: string;
  buyerEmail: string | null;
  tickets: TicketRow[];
};

/** Everything a ticket PDF or the ticket email needs, for one paid payment. */
export async function loadTicketBundle(paymentId: string): Promise<TicketBundle | null> {
  const tickets = await ensureTickets(paymentId);
  if (!tickets.length) return null;
  const p = await queryOne<{
    merchant_id: string; business_name: string | null; business_country: string | null;
    amount: string | null; payer_fee: string | null; currency: string | null; quantity: number | null;
    reference: string | null; short_id: string | null; buyer_email: string | null;
  }>(
    `SELECT mp.merchant_id, m.business_name, m.business_country, mp.amount, mp.payer_fee, mp.currency,
            mp.quantity, mp.reference, mp.payment_link_short_id AS short_id, mp.buyer_email
       FROM merchant_payments mp JOIN merchants m ON m.id = mp.merchant_id
      WHERE mp.id = $1`,
    [paymentId]
  );
  if (!p) return null;

  let event = p.reference ?? '';
  let startsAt: string | null = null;
  let venue: string | null = null;
  let image: TicketBundle['image'] = null;
  const base = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
  if (p.short_id && base) {
    try {
      const r = await fetch(`${base}/api/plugin/payment-links/${encodeURIComponent(p.short_id)}/event`, { cache: 'no-store' });
      if (r.ok) {
        const e = await r.json();
        event = e.reference || event;
        startsAt = e.event_starts_at ?? null;
        venue = e.event_venue ?? null;
        if (e.has_image) {
          const ir = await fetch(`${base}/api/plugin/payment-links/${encodeURIComponent(p.short_id)}/image`, { cache: 'no-store' });
          const type = ir.headers.get('content-type') || '';
          if (ir.ok && /^image\/(jpeg|png)$/.test(type)) image = { data: new Uint8Array(await ir.arrayBuffer()), type };
        }
      }
    } catch (err) {
      console.warn('[tickets] event lookup failed', String(err));
    }
  }

  const qty = p.quantity && p.quantity > 0 ? p.quantity : tickets.length;
  const paid = p.amount != null ? Number(p.amount) - (p.payer_fee != null ? Number(p.payer_fee) : 0) : null;
  return {
    paymentId,
    merchantId: p.merchant_id,
    merchantName: p.business_name ?? '',
    lang: (p.business_country ?? 'LT') === 'GB' ? 'en' : 'lt',
    event: event || (p.business_name ?? ''),
    startsAt,
    venue,
    image,
    pricePerTicket: paid != null && qty ? Math.round((paid / qty) * 100) / 100 : null,
    currency: (p.currency || 'EUR').toUpperCase(),
    buyerEmail: p.buyer_email,
    tickets,
  };
}
