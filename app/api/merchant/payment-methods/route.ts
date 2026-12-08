import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { query, queryOne } from '@/lib/db';

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const row = await queryOne<{
    business_country: string | null;
    business_currency: string | null;
    enabled_methods: string[] | null;
  }>(
    'SELECT business_country, business_currency, enabled_methods FROM merchants WHERE id = $1',
    [session.id]
  );

  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  return NextResponse.json({
    country: row.business_country ?? 'GB',
    currency: row.business_currency ?? 'GBP',
    enabled_methods: row.enabled_methods ?? ['cards', 'apple_pay', 'google_pay', 'revolut_pay', 'bacs', 'bank_transfer', 'klarna', 'afterpay'],
  });
}

export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json();
  const { enabled_methods } = body as { enabled_methods: unknown };

  if (!Array.isArray(enabled_methods)) {
    return NextResponse.json({ error: 'enabled_methods must be an array' }, { status: 400 });
  }

  // ESTO instalments may be on only once the merchant's own ESTO keys are
  // stored and proven - otherwise the pay page would offer a button whose
  // every press fails, in front of a payer who did nothing wrong.
  let methods = enabled_methods;
  if (methods.includes('esto')) {
    const esto = await queryOne<{ ok: boolean }>(
      `SELECT (esto_shop_id IS NOT NULL AND esto_secret_key IS NOT NULL) AS ok
         FROM merchants WHERE id = $1`,
      [session.id]
    ).catch(() => null);
    if (!esto?.ok) {
      return NextResponse.json({ error: 'esto_not_connected' }, { status: 409 });
    }
  }
  methods = Array.from(new Set(methods));

  await query(
    'UPDATE merchants SET enabled_methods = $1 WHERE id = $2',
    [JSON.stringify(methods), session.id]
  );

  return NextResponse.json({ success: true });
}
