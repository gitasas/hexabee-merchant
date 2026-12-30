import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { aiOrigin } from '@/lib/ai-auth';
import { cancelDraft, confirmDraft, readDraft, readLinkDraft } from '@/lib/ai-drafts';
import { cleanLetter, letterChoices, type LetterMerchant } from '@/lib/ai-letter';
import { buildManualInvoice, cleanPurpose } from '@/lib/invoice-manual';
import { queryOne } from '@/lib/db';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  const d = await readDraft(session.id, id);
  if (!d) {
    const link = await readLinkDraft(session.id, id);
    return link ? NextResponse.json({ link }) : NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const [m, built] = [
    await queryOne<LetterMerchant & { use_invoice_payment_purpose: boolean | null }>(
      'SELECT invoice_email_subject, invoice_email_body, reminder_language, business_country, use_invoice_payment_purpose FROM merchants WHERE id = $1', [session.id]),
    buildManualInvoice(d.input),
  ];
  const letters = m && built.ok ? letterChoices(m, {
    name: built.invoice.payerName, amountCents: d.amount_cents, dueDate: d.input.dueDate ?? '', lines: built.invoice.lines,
  }, d.input.letter) : [];
  return NextResponse.json({
    status: d.expired ? 'expired' : d.status, client: d.client_name, amount_cents: d.amount_cents,
    number: d.invoice_number, name: d.input.payerName, email: d.input.payerEmail ?? '',
    email_cc: d.input.payerEmailCc ?? '', due_date: d.input.dueDate ?? '', letters,
    // Shown only where the bank payment really carries it, as in the invoice form.
    purpose: m?.use_invoice_payment_purpose === true ? cleanPurpose(d.input.paymentPurpose) : null,
  });
}

/** `send` creates the invoice and emails it; `cancel` drops it. Only a person in the portal gets here. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (req.headers.get('origin') !== aiOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { id } = await params;
  const { action, letter: typed, purpose } = await req.json().catch(() => ({ action: '' }));
  if (action === 'cancel') {
    return (await cancelDraft(session.id, id))
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ ok: false, error: 'closed' }, { status: 409 });
  }
  if (action !== 'send') return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  // What was on screen is what goes out. A page without it (an old tab) must reload.
  const letter = cleanLetter(typed);
  if (!letter) return NextResponse.json({ ok: false, error: 'bad_letter' }, { status: 400 });
  const r = await confirmDraft(session.id, id, letter, typeof purpose === 'string' ? cleanPurpose(purpose) : undefined);
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
