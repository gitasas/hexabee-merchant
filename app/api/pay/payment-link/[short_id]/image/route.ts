import { NextRequest, NextResponse } from 'next/server';

const CL_URL = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');

/** Public: the event picture of a ticket link, shown on the pay page and the ticket. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ short_id: string }> }) {
  const { short_id } = await params;
  if (!CL_URL || !/^[A-Za-z0-9]{4,32}$/.test(short_id)) return new NextResponse(null, { status: 404 });
  try {
    const res = await fetch(`${CL_URL}/api/plugin/payment-links/${encodeURIComponent(short_id)}/image`, { cache: 'no-store' });
    if (!res.ok) return new NextResponse(null, { status: 404 });
    const type = res.headers.get('content-type') || '';
    if (!/^image\/(jpeg|png|webp)$/.test(type)) return new NextResponse(null, { status: 404 });
    return new NextResponse(await res.arrayBuffer(), {
      status: 200,
      headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
