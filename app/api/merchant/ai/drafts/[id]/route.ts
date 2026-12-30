import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { aiOrigin } from '@/lib/ai-auth';
import { cancelDraft, confirmDraft, readDraft } from '@/lib/ai-drafts';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const d = await readDraft(session.id, (await params).id);
  if (!d) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json({
    status: d.expired ? 'expired' : d.status, client: d.client_name, amount_cents: d.amount_cents,
    number: d.invoice_number, name: d.input.payerName, email: d.input.payerEmail ?? '',
    email_cc: d.input.payerEmailCc ?? '', due_date: d.input.dueDate ?? '',
  });
}

/** `send` creates the invoice and emails it; `cancel` drops it. Only a person in the portal gets here. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (req.headers.get('origin') !== aiOrigin(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { id } = await params;
  const { action } = await req.json().catch(() => ({ action: '' }));
  if (action === 'cancel') {
    return (await cancelDraft(session.id, id))
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ ok: false, error: 'closed' }, { status: 409 });
  }
  if (action !== 'send') return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  const r = await confirmDraft(session.id, id);
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
