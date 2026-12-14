import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { queryOne } from '@/lib/db';

const CL_URL = (process.env.ADMIN_API_BASE_URL || '').replace(/\/$/, '');
const SERVICE_TOKEN = process.env.HEXABEE_ADMIN_API_TOKEN || ''; // same value as on cooperative-luck

function clHeaders(merchantId: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Admin-Token': SERVICE_TOKEN,
    'X-Merchant-Id': merchantId,
  };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;

  try {
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${id}`, {
      headers: clHeaders(session.id),
      cache: 'no-store',
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch payment link' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;

  try {
    const body = await req.json();
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${id}`, {
      method: 'PATCH',
      headers: clHeaders(session.id),
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update payment link' },
      { status: 500 }
    );
  }
}

/**
 * "Delete" from the links page (2026-12-14, Inga Motuzaitė: test links she
 * could not get rid of). A link nobody ever tried to pay through is removed
 * for good; any other is only disabled - and hidden by the page - because
 * payments, receipts and tickets name it. Answers `{ deleted }` or
 * `{ disabled }` so the page can say which happened.
 *
 * "Tried to pay" is read from `merchant_payments`, which this app holds:
 * `used_count` moves only when a payment completes, so a started-and-abandoned
 * attempt would otherwise look unused. If that read fails we disable rather
 * than delete - the safe direction.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;

  const disable = async () => {
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${id}`, {
      method: 'DELETE', headers: clHeaders(session.id),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(res.ok ? { ok: true, disabled: true } : data, { status: res.status });
  };

  try {
    const res = await fetch(`${CL_URL}/api/admin/payment-links/${id}`, {
      headers: clHeaders(session.id), cache: 'no-store',
    });
    if (!res.ok) return NextResponse.json({ error: 'Not found' }, { status: res.status });
    const link = await res.json() as { short_id?: string; used_count?: number };
    if ((link.used_count ?? 0) > 0 || !link.short_id) return disable();

    let attempts = 1;
    try {
      const row = await queryOne<{ n: number }>(
        'SELECT COUNT(*)::int AS n FROM merchant_payments WHERE merchant_id = $1 AND payment_link_short_id = $2',
        [session.id, link.short_id],
      );
      attempts = row?.n ?? 1;
    } catch (err) {
      console.error('[payment-links] attempt check failed, disabling instead', String(err));
    }
    if (attempts > 0) return disable();

    const del = await fetch(`${CL_URL}/api/admin/payment-links/${id}?hard=true`, {
      method: 'DELETE', headers: clHeaders(session.id),
    });
    if (del.status === 409) return disable();
    const data = await del.json().catch(() => ({}));
    return NextResponse.json(del.ok ? { ok: true, deleted: true } : data, { status: del.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to delete payment link' },
      { status: 500 }
    );
  }
}
