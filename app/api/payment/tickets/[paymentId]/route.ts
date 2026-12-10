import { NextRequest, NextResponse } from 'next/server';
import { loadTicketBundle } from '@/lib/tickets';
import { renderTicketsPdf } from '@/lib/ticket-pdf';

export const runtime = 'nodejs';

/**
 * The tickets of one paid payment as a PDF: `?layout=phone` (default, one per
 * page) or `?layout=print` (three to an A4). Public like the receipt it sits
 * on - the payment id is an unguessable uuid, and the receipt page already
 * shows the same holder and event to whoever holds it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const layout = req.nextUrl.searchParams.get('layout') === 'print' ? 'print' : 'phone';
  try {
    const bundle = await loadTicketBundle(paymentId);
    if (!bundle) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    const pdf = await renderTicketsPdf(bundle, layout);
    const name = layout === 'print' ? 'bilietai-spausdinti.pdf' : 'bilietai.pdf';
    return new NextResponse(Buffer.from(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${name}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    console.error('[tickets pdf] failed', String(err));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
