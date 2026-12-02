import { NextRequest, NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import { findNotice } from '@/lib/notice';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One invoice of a payment notice, as a PDF to look at - not an attachment
 * (the letter carries none, by decision). Reachable only through the notice's
 * own random token, and only for an invoice that belongs to that notice, so a
 * guessed invoice id opens nothing.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const notice = await findNotice(token);
    if (!notice) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const row = await queryOne<{ pdf_bytes: Buffer | null; invoice_number: string | null }>(
      `SELECT pdf_bytes, invoice_number FROM merchant_invoices
        WHERE id = $1 AND merchant_id = $2 AND notice_id = $3`,
      [id, notice.merchant_id, notice.id]
    );
    if (!row?.pdf_bytes) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const name = (row.invoice_number || 'invoice').replace(/[^\p{L}\p{N}._-]+/gu, '_');
    return new NextResponse(new Uint8Array(row.pdf_bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}.pdf`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    console.error('[notice] pdf failed', String(err));
    return NextResponse.json({ error: 'Lookup failed' }, { status: 500 });
  }
}
