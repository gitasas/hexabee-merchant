import { completeLines, type AiLine } from './ai-lines';
import { buildManualInvoice, cleanPurpose, type ManualInvoiceInput } from './invoice-manual';
import { EMAIL_RE } from './mask-email';
import type { ImportedInvoice } from './invoice-import';

/** One invoice as an assistant described it, checked. Shared by one invoice and by a list. */
export type AiInvoice = {
  customer_name: string; customer_email?: string; company_code?: string; vat_code?: string; address?: string;
  due_date?: string; payment_purpose?: string; lines: AiLine[];
};

export const INPUT_ERRORS: Record<string, string> = {
  no_due_date: 'due_date is required, as YYYY-MM-DD. Ask the user for it.',
  no_payer_name: 'customer_name is required.',
  no_lines: 'At least one line is required.',
  line_no_description: 'Every line needs a description.',
  line_bad_amount: 'Every line needs either amount, or quantity and unit_price, with at most two decimals.',
};

type Checked = { ok: true; input: ManualInvoiceInput; invoice: ImportedInvoice } | { ok: false; error: string };

export function checkInvoice(a: AiInvoice, usesPurpose: boolean, now = Date.now()): Checked {
  const no = (error: string): Checked => ({ ok: false, error });
  const lines = completeLines(a.lines);
  if (!lines) return no('Quantity times unit_price does not equal amount on one of the lines. Check the figures with the user.');
  if (!a.due_date) return no(INPUT_ERRORS.no_due_date);
  const day = new Date(`${a.due_date}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== a.due_date) return no('due_date is not a real date.');
  if (day.getTime() < now - 36 * 3600_000) return no('due_date is in the past. Ask the user for the right one.');
  const email = a.customer_email?.trim() || undefined;
  if (email && !EMAIL_RE.test(email)) return no('customer_email is not a valid address.');
  // Asked only where the bank payment really carries it; elsewhere it carries
  // the invoice number whatever is written here.
  if (usesPurpose && a.payment_purpose === undefined) {
    return no('Ask the user what payment purpose the customer\'s bank should show: a text such as "Už konsultaciją" or "Už Rytį Černiauską" (who or what is paid for), or only the invoice number. Then call again with payment_purpose, or with an empty string for the number only. For several invoices of the same kind ask once.');
  }
  const input: ManualInvoiceInput = {
    payerName: a.customer_name, payerEmail: email, companyCode: a.company_code, vatCode: a.vat_code,
    address: a.address, dueDate: a.due_date, lines,
    ...(usesPurpose ? { paymentPurpose: cleanPurpose(a.payment_purpose) } : {}),
  };
  const built = buildManualInvoice(input);
  if (built.ok === false) return no(INPUT_ERRORS[built.error] ?? 'The invoice details are incomplete.');
  return { ok: true, input, invoice: built.invoice };
}

/** Indexes of invoices that repeat an earlier one: same customer, same total. */
export function repeats(rows: { name: string; cents: number }[]): number[] {
  const seen = new Set<string>();
  return rows.flatMap((r, i) => {
    const k = `${r.name.trim().toLowerCase()}|${r.cents}`;
    if (seen.has(k)) return [i];
    seen.add(k);
    return [];
  });
}
