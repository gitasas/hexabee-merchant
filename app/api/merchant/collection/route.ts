import { NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { backendApi, backendGet } from '@/lib/ledger-render';

/**
 * Debt collection (hexabee-backend/app/collection.py): the 30-day warning and
 * the handover list. `enabled` is false for every merchant with no contract
 * with a collector, and the Invoices page then shows no card at all.
 *
 * A backend that has not deployed the feature answers 404; read as "not
 * enabled", so this app can ship first.
 */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const api = backendApi();
  if (!api) return NextResponse.json({ enabled: false });
  try {
    const { status, body } = await backendGet(api, '/api/plugin/merchant-collection', { merchant_id: session.id });
    if (status !== 200) return NextResponse.json({ enabled: false });
    return NextResponse.json(body);
  } catch (err) {
    console.error('[merchant/collection] summary failed', String(err));
    return NextResponse.json({ enabled: false });
  }
}
