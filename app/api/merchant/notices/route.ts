import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet } from '@/lib/ledger-render';

/**
 * Payment notices for older debts (hexabee-backend/app/notices.py): what
 * building would collect, and where built notices stand. The Invoices page
 * shows its card only when one of the two is non-empty.
 *
 * A backend that has not deployed the feature yet answers 404; that is read
 * as "nothing to show", so this app can ship first.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ available: false });
  const before = req.nextUrl.searchParams.get('before') ?? '';
  try {
    const params: Record<string, string> = { merchant_id: session.id };
    if (/^\d{4}-\d{2}-\d{2}$/.test(before)) params.before = before;
    const { status, body } = await backendGet(api, '/api/plugin/merchant-notices', params);
    if (status !== 200) return NextResponse.json({ available: false });
    return NextResponse.json({ available: true, ...body });
  } catch (err) {
    console.error('[merchant/notices] summary failed', String(err));
    return NextResponse.json({ available: false });
  }
}
