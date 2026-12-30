import { DEFAULT_TEMPLATE, breakdownText, monthVars, renderTemplate } from './invoice-email-template';

/**
 * The letter an invoice prepared by an assistant goes out with.
 *
 * The person sees the finished text and may change it for this one invoice.
 * Everything is already filled in except the number, which does not exist until
 * they press the button, so `{invoice}` stays in the text and the backend
 * replaces it. The pay button and link are added under it by the backend.
 */

export type Letter = { subject: string; body: string };
export type LetterChoice = Letter & { id: 'prepared' | 'mine' | 'standard' };

export type LetterMerchant = {
  invoice_email_subject: string | null; invoice_email_body: string | null;
  reminder_language: string | null; business_country: string | null;
};
export type LetterInvoice = {
  name: string; amountCents: number; dueDate: string;
  lines: { description: string; qty?: number | null; amount: number }[];
};

export const SUBJECT_MAX = 200;
export const BODY_MAX = 5000;

export function letterChoices(m: LetterMerchant, inv: LetterInvoice, prepared?: Partial<Letter> | null, at = new Date()): LetterChoice[] {
  const set = (m.reminder_language ?? '').toLowerCase();
  const lang = set === 'lt' || (!set && (m.business_country ?? '').toUpperCase() === 'LT') ? 'lt' : 'en';
  const d = DEFAULT_TEMPLATE[lang];
  const vars = {
    name: inv.name, invoice: '{invoice}', amount: `${(inv.amountCents / 100).toFixed(2)} EUR`, due: inv.dueDate,
    breakdown: breakdownText(inv.lines.map(l => ({ ...l, amount: (l.amount / 100).toFixed(2) })), 'EUR'),
    ...monthVars(lang, at),
  };
  const make = (id: LetterChoice['id'], subject: string, body: string): LetterChoice =>
    ({ id, subject: renderTemplate(subject, vars).trim(), body: renderTemplate(body, vars).trim() });
  const out: LetterChoice[] = [];
  const mySubject = m.invoice_email_subject || d.subject;
  if (prepared?.body || prepared?.subject) {
    out.push(make('prepared', prepared.subject || mySubject, prepared.body || m.invoice_email_body || d.body));
  }
  if (m.invoice_email_subject || m.invoice_email_body) out.push(make('mine', mySubject, m.invoice_email_body || d.body));
  out.push(make('standard', d.subject, d.body));
  return out;
}

/** What the person had on screen when they pressed the button, or null if unusable. */
export function cleanLetter(v: unknown): Letter | null {
  if (!v || typeof v !== 'object') return null;
  const { subject, body } = v as Record<string, unknown>;
  if (typeof subject !== 'string' || typeof body !== 'string') return null;
  const s = subject.replace(/\s+/g, ' ').trim(), b = body.replace(/\r\n/g, '\n').trim();
  return s && b && s.length <= SUBJECT_MAX && b.length <= BODY_MAX ? { subject: s, body: b } : null;
}
