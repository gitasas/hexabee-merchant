/**
 * What a payment notice charges, and what the payer's bank shows.
 *
 * A notice (hexabee-backend/app/notices.py) collects one payer's unpaid
 * invoices from earlier periods. The payer ticks which of them they are paying
 * - all by default - and pays them in ONE payment. This file is the only place
 * that turns a selection into an amount and a payment purpose, and it is pure
 * so `npm run verify:notice` can pin it.
 *
 * ⚠️ The amount is never taken from the browser. `/api/payment/montonio`
 * passes the ids the payer ticked and the rows still open in the ledger; a
 * ticked id that is no longer open (paid in the meantime, or never on this
 * notice) refuses the whole payment, so the payer reloads and sees the truth
 * instead of paying for an invoice twice.
 */

export const NOTICE_PURPOSE_MAX = 140;

export type OpenNoticeInvoice = {
  id: string;
  invoice_number: string;
  amount: string | number;
  currency: string | null;
};

export type NoticeSelection =
  | { ok: true; ids: string[]; numbers: string[]; amountCents: number; currency: string }
  | { ok: false; error: 'empty' | 'stale' | 'currency' };

function cents(value: string | number): number {
  return Math.round(Number(value) * 100);
}

/**
 * The ticked invoices, in the notice's own order (oldest first), with their
 * sum in cents. Duplicates in the request count once.
 */
export function selectFromNotice(open: OpenNoticeInvoice[], requested: unknown): NoticeSelection {
  if (!Array.isArray(requested) || requested.length === 0) return { ok: false, error: 'empty' };
  const wanted = new Set<string>();
  for (const id of requested) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'stale' };
    wanted.add(id.toLowerCase());
  }
  const byId = new Map(open.map(r => [r.id.toLowerCase(), r]));
  for (const id of wanted) if (!byId.has(id)) return { ok: false, error: 'stale' };

  const chosen = open.filter(r => wanted.has(r.id.toLowerCase()));
  const currencies = new Set(chosen.map(r => (r.currency || 'EUR').toUpperCase()));
  if (currencies.size !== 1) return { ok: false, error: 'currency' };
  const amountCents = chosen.reduce((sum, r) => sum + cents(r.amount), 0);
  if (!(amountCents > 0)) return { ok: false, error: 'empty' };
  return {
    ok: true,
    ids: chosen.map(r => r.id),
    numbers: chosen.map(r => r.invoice_number),
    amountCents,
    currency: [...currencies][0],
  };
}

/**
 * The payment purpose: `<numbers> <buyer code> <name>`, the same order as a
 * single Rivilė invoice's purpose (`Ž260359 Z2193 Ieva Kaminskienė`).
 *
 * ⚠️ The code and the name are what the bookkeeper reconciles by (Brigita:
 * "Z2163" or "Darius Oliškevičius"), so they ALWAYS survive the 140-character
 * cut. Invoice numbers are dropped from the end, whole, never cut mid-number -
 * a half number would match nothing in her books.
 */
export function noticePurpose(numbers: string[], code: string | null, name: string | null): string {
  const head = [code, name].map(v => (v ?? '').trim()).filter(Boolean).join(' ');
  const nums = numbers.map(n => n.trim()).filter(Boolean);
  for (let k = nums.length; k > 0; k--) {
    const line = [nums.slice(0, k).join(', '), head].filter(Boolean).join(' ');
    if (line.length <= NOTICE_PURPOSE_MAX) return line;
  }
  return head.slice(0, NOTICE_PURPOSE_MAX).trim() || nums.join(', ').slice(0, NOTICE_PURPOSE_MAX);
}

const DESCRIBE_MAX = 160;

/**
 * What an invoice was for, from its own lines - every description once, in
 * order. ⚠️ The same rule as `describe()` in hexabee-backend/app/notices.py,
 * which puts it in the letter: the page and the letter must name an invoice
 * the same way. Both are pinned (`verify:notice`, `check_notices.py`).
 */
export function describeInvoice(lineItems: unknown): string {
  if (!Array.isArray(lineItems)) return '';
  const seen: string[] = [];
  for (const item of lineItems) {
    if (!item || typeof item !== 'object') continue;
    const text = String((item as { description?: unknown }).description ?? '').split(/\s+/).filter(Boolean).join(' ');
    if (text && !seen.includes(text)) seen.push(text);
  }
  const out = seen.join(', ');
  return out.length <= DESCRIBE_MAX ? out : out.slice(0, DESCRIBE_MAX - 1).trimEnd() + '…';
}
