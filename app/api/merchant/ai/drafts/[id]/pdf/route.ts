import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { prepareDraft, readDraft } from '@/lib/ai-drafts';
import { toInvoiceDoc } from '@/lib/invoice-issue';
import { renderInvoicePdf } from '@/lib/invoice-pdf';

export const runtime = 'nodejs';

/** The document as it will look. The number is taken only when the person confirms. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const d = await readDraft(session.id, (await params).id);
  if (!d) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const p = await prepareDraft(session.id, d.input);
  if (!p.ok) return NextResponse.json(p.body, { status: p.status });
  const { bytes } = await renderInvoicePdf(toInvoiceDoc(p.built.invoice, p.settings, { ...p.ctx, number: d.invoice_number ?? 'PERŽIŪRA' }));
  return new NextResponse(Buffer.from(bytes), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="perziura.pdf"', 'Cache-Control': 'no-store' },
  });
}
