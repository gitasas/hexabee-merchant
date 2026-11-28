/**
 * A ledger row the merchant's accounting issued, as a document we can render
 * (2026-11-28).
 *
 * Rivilė's API cannot hand over the invoice it prints, so for an imported row
 * HexaBee draws one from the same data - in the merchant's chosen layout, which
 * for SB „Žaluma" is Rivilė's own. Two rules from `invoice-pdf.ts` matter here:
 *
 * - ⚠️ **The ROW's amount is what the payer owes, and the document must say
 *   the same.** It is `totalPRDue` from Rivilė - what is still owed - and can
 *   be less than the lines when part was paid already. The difference is
 *   printed as "Jau apmokėta" rather than left for the pay link and the PDF to
 *   disagree.
 * - ⚠️ **Rivilė's line amounts include VAT** (`amountWithTax`), so a VAT payer
 *   is rendered with `amountsIncludeVat: true` whatever their issuing setting
 *   says - that setting answers a question about THEIR spreadsheets, not about
 *   what Rivilė already computed.
 */
import type { InvoiceDoc, InvoiceLine } from './invoice-pdf';
import type { IssueSettings } from './invoice-issue';

export type LedgerRow = {
  id: string;
  invoice_number: string;
  amount: number | null;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  payer_name: string | null;
  payer_email: string | null;
  payer_phone: string | null;
  payer_address: string | null;
  payer_code: string | null;
  payment_purpose: string | null;
  line_items: Array<Record<string, unknown>>;
  from_rivile?: boolean;
};

const cents = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const text = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

export function ledgerLines(items: Array<Record<string, unknown>>): InvoiceLine[] {
  return items.map((item) => {
    const amount = cents(item.amount);
    if (amount === null) {
      return { description: text(item.description) ?? '', amount: 0, textOnly: true };
    }
    const price = text(String(item.price ?? ''));
    const priceCents = price !== null ? cents(price) : null;
    return {
      description: text(item.description) ?? '',
      amount,
      qty: num(item.qty),
      unit: text(item.unit),
      code: text(item.code),
      priceExact: price,
      unitPrice: priceCents,
      discountPct: num(item.discount),
    };
  });
}

export function ledgerInvoiceDoc(row: LedgerRow, settings: IssueSettings, layout?: string | null): InvoiceDoc {
  const lines = ledgerLines(row.line_items ?? []);
  const owed = cents(row.amount);
  // No lines at all (a BCC row nobody broke down): one line for the whole sum,
  // so the document still states what it is for.
  if (!lines.some((l) => !l.textOnly) && owed !== null) {
    lines.unshift({ description: row.payment_purpose ?? row.invoice_number, amount: owed });
  }
  const gross = lines.reduce((sum, l) => sum + l.amount, 0);
  const balance = owed === null ? 0 : owed - gross;
  const chosen = (layout ?? settings.invoice_layout) === 'rivile' ? 'rivile' : 'standard';
  return {
    number: row.invoice_number,
    issueDate: row.issue_date ?? '',
    dueDate: row.due_date,
    currency: row.currency || 'EUR',
    seller: {
      name: settings.business_name ?? '',
      companyCode: settings.company_code,
      vatCode: settings.is_vat_payer ? settings.invoice_vat_code : null,
      address: settings.invoice_address,
      bankName: settings.invoice_bank_name,
      accountNumber: settings.iban,
      bankCode: settings.invoice_bank_code ?? null,
      swift: settings.invoice_swift ?? null,
    },
    buyer: {
      name: row.payer_name ?? '',
      address: row.payer_address,
      email: row.payer_email,
      phone: row.payer_phone && /^370\d{8}$/.test(row.payer_phone) ? `+${row.payer_phone}` : row.payer_phone,
      companyCode: row.payer_code,
    },
    lines,
    vat: settings.is_vat_payer && (settings.invoice_vat_rate ?? 0) > 0
      ? { kind: 'registered', rate: settings.invoice_vat_rate as number, amountsIncludeVat: true }
      : settings.is_vat_payer ? { kind: 'registered', rate: 0 } : { kind: 'none' },
    openingBalance: balance,
    balanceLabel: balance < 0 ? 'paid' : 'debt',
    paymentPurpose: chosen === 'standard' ? row.payment_purpose : null,
    issuedBy: settings.invoice_issuer_name ?? null,
    amountInWords: false,
    lang: 'lt',
    layout: chosen,
  };
}
