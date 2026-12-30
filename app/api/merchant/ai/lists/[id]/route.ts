import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { query, queryOne } from '@/lib/db';
import { readList } from '@/lib/ai-drafts';
import { letterTemplates, type LetterMerchant } from '@/lib/ai-letter';
import { repeats } from '@/lib/ai-invoice-input';
import { cleanPurpose } from '@/lib/invoice-manual';

export const runtime = 'nodejs';

/**
 * A list of invoices an assistant prepared. The page sends them one by one
 * through `/drafts/[id]`, so an interrupted send continues where it stopped.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const rows = await readList(session.id, (await params).id);
  if (!rows.length) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const [m, recent] = await Promise.all([
    queryOne<LetterMerchant & { use_invoice_payment_purpose: boolean | null }>(
      'SELECT invoice_email_subject, invoice_email_body, reminder_language, business_country, use_invoice_payment_purpose FROM merchants WHERE id = $1', [session.id]),
    // The same customer, the same sum, in the last 25 days: most often a list prepared twice.
    query<{ name: string; cents: number; number: string | null }>(
      `SELECT payer_name AS name, round(amount * 100)::int AS cents, invoice_number AS number FROM merchant_invoices
        WHERE merchant_id = $1 AND created_at > now() - interval '25 days' AND payer_name = ANY($2)`,
      [session.id, rows.map(r => r.input.payerName)]),
  ]);
  const again = new Set(repeats(rows.map(r => ({ name: r.input.payerName, cents: r.amount_cents }))));
  return NextResponse.json({
    client: rows[0].client_name,
    letters: m ? letterTemplates(m, rows[0].input.letter) : [],
    uses_purpose: m?.use_invoice_payment_purpose === true,
    invoices: rows.map((r, i) => ({
      id: r.id, status: r.expired ? 'expired' : r.status, number: r.invoice_number, name: r.input.payerName,
      email: [r.input.payerEmail, r.input.payerEmailCc].filter(Boolean).join(', '), due_date: r.input.dueDate ?? '',
      what: r.input.lines.map(l => l.description).join(', '), amount_cents: r.amount_cents, purpose: cleanPurpose(r.input.paymentPurpose),
      repeated: again.has(i),
      earlier: r.status === 'pending' ? recent.find(x => x.name === r.input.payerName && x.cents === r.amount_cents)?.number ?? null : null,
    })),
  });
}
