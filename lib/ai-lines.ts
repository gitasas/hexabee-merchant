import { moneyToCents, type ManualLineInput } from './invoice-manual';

export type AiLine = {
  description: string; amount?: number | string; quantity?: number | string; unit?: string; unit_price?: number | string;
};

const str = (v: number | string | undefined) => (v === undefined ? '' : String(v).trim());
const euros = (cents: number) => (cents / 100).toFixed(2);

/**
 * Lines as an assistant gave them, completed so the document always prints a
 * quantity, a unit and a price. "60 EUR for a consultation" is one unit at
 * 60.00 (2026-12-30: the first real invoice printed neither).
 *
 * Returns null when the figures contradict each other. In the form a typed
 * amount wins; an assistant that multiplied wrongly must be told instead.
 */
export function completeLines(lines: AiLine[]): ManualLineInput[] | null {
  const out: ManualLineInput[] = [];
  for (const l of lines) {
    let qty = str(l.quantity), price = str(l.unit_price);
    const amount = str(l.amount);
    const cents = moneyToCents(amount), p = moneyToCents(price);
    const n = qty ? Number(qty.replace(',', '.')) : null;
    if (n !== null && !(n > 0)) return null;
    if (n === null && !price) { qty = '1'; price = amount; }
    else if (n === null && p) {
      if (cents === null) qty = '1';
      else if (cents % p === 0 && cents / p > 0) qty = String(cents / p);
      else return null;
    } else if (n !== null && !price && cents !== null && Number.isInteger(cents / n)) price = euros(cents / n);
    else if (n !== null && p !== null && cents !== null && Math.round(n * p) !== cents) return null;
    out.push({ description: l.description, amount, qty, unit: l.unit?.trim() || 'vnt.', unitPrice: price });
  }
  return out;
}
