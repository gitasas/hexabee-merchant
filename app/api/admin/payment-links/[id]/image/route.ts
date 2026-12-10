import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';

const CL_URL = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
const SERVICE_TOKEN = process.env.HEXABEE_ADMIN_API_TOKEN || '';

function headers(merchantId: string) {
  return { 'Content-Type': 'application/json', 'X-Admin-Token': SERVICE_TOKEN, 'X-Merchant-Id': merchantId };
}

/**
 * The event picture of a ticket link. The browser shrinks it to a JPEG first
 * (lib/event-image.ts); the backend checks type, magic bytes and size again,
 * because it is served back on a public page.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  try {
    const body = await req.json();
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${encodeURIComponent(id)}/image`, {
      method: 'PUT',
      headers: headers(session.id),
      body: JSON.stringify({ content_type: body.content_type, data_b64: body.data_b64 }),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error('[payment-link image] upload failed', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  try {
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${encodeURIComponent(id)}/image`, {
      method: 'DELETE', headers: headers(session.id),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error('[payment-link image] delete failed', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
}
