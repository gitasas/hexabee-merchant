import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';

const CL_URL = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
const SERVICE_TOKEN = process.env.HEXABEE_ADMIN_API_TOKEN || '';

/** Date and venue of a ticket link's event. Scoped by the session's merchant. */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  try {
    const body = await req.json();
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${encodeURIComponent(id)}/event`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': SERVICE_TOKEN, 'X-Merchant-Id': session.id },
      body: JSON.stringify({
        event_starts_at: typeof body.event_starts_at === 'string' && body.event_starts_at ? body.event_starts_at : null,
        event_venue: typeof body.event_venue === 'string' ? body.event_venue : null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error('[payment-link event] failed', String(err));
    return NextResponse.json({ error: 'upstream' }, { status: 502 });
  }
}
