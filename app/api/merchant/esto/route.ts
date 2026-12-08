import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { liveRole } from '@/lib/merchant-role';
import { query, queryOne } from '@/lib/db';
import { estoSchedulesFor } from '@/lib/esto';

/**
 * ESTO instalments ("Mokėti dalimis") - onboarding half. See the parent repo's
 * ESTO_INTEGRATION.md.
 *
 * The merchant contracts with ESTO directly, ESTO pays the merchant, and
 * HexaBee earns nothing from ESTO. So, as on the Montonio rail, there are two
 * steps only the merchant can take: ask for it (we announce them to ESTO, once)
 * and paste the keys ESTO issues after its own checks (proven before stored).
 *
 * GET  -> state of the card; the secret key is never returned.
 * POST { action: 'request' }                      -> ask for instalments
 * POST { action: 'keys', shopId, secretKey }      -> store proven keys (owner)
 * POST { action: 'disconnect' }                   -> forget the keys (owner)
 */

const ESTO_COUNTRIES = ['EE', 'LV', 'LT'];

type Row = {
  business_name: string | null;
  company_code: string | null;
  business_country: string | null;
  iban: string | null;
  phone: string | null;
  owner_email: string | null;
  esto_shop_id: string | null;
  has_secret: boolean;
  esto_requested_at: string | null;
  esto_notified_at: string | null;
  esto_methods: unknown;
  enabled_methods: unknown;
};

async function readRow(merchantId: string): Promise<Row | null> {
  return queryOne<Row>(
    `SELECT m.business_name, m.company_code, m.business_country, m.iban, m.phone,
            COALESCE(
              (SELECT u.email FROM merchant_users u
                WHERE u.merchant_id = m.id AND u.role = 'owner'
                ORDER BY u.created_at LIMIT 1),
              m.email) AS owner_email,
            m.esto_shop_id, (m.esto_secret_key IS NOT NULL) AS has_secret,
            m.esto_requested_at, m.esto_notified_at, m.esto_methods, m.enabled_methods
       FROM merchants m WHERE m.id = $1`,
    [merchantId]
  );
}

function backendHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.BACKEND_API_TOKEN) h['X-Backend-Token'] = process.env.BACKEND_API_TOKEN;
  return h;
}

function isMissingColumn(err: unknown): boolean {
  return /column .*esto_/i.test(String(err));
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let row: Row | null;
  try {
    row = await readRow(session.id);
  } catch (err) {
    // A merchant app deployed before the backend migration: the card is
    // simply not offered yet, rather than the whole page failing.
    if (isMissingColumn(err)) return NextResponse.json({ available: false });
    throw err;
  }
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const country = (row.business_country ?? '').toUpperCase();
  const configured = !!row.esto_shop_id && row.has_secret;
  return NextResponse.json({
    // Shown to a merchant in an ESTO country, and to anyone already connected,
    // so a changed country cannot hide a live integration.
    available: ESTO_COUNTRIES.includes(country) || configured,
    requested: !!row.esto_requested_at,
    requestedAt: row.esto_requested_at,
    notified: !!row.esto_notified_at,
    configured,
    shopId: row.esto_shop_id,
    methods: Array.isArray(row.esto_methods) ? row.esto_methods : [],
    // Whether checkout can show the method at all: only ESTO 3 and Pay Later
    // are offered, so a merchant with neither enabled at ESTO sees why.
    offerable: estoSchedulesFor(row.esto_methods).length > 0,
    missing: missingForRequest(row),
  });
}

/** What ESTO needs before it can start its own onboarding. */
function missingForRequest(row: Row): string[] {
  const missing: string[] = [];
  if (!row.business_name?.trim()) missing.push('business_name');
  if (!row.company_code?.trim()) missing.push('company_code');
  if (!row.iban?.trim()) missing.push('iban');
  return missing;
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const action = String(body?.action ?? '');

  const row = await readRow(session.id).catch(err => {
    if (isMissingColumn(err)) return null;
    throw err;
  });
  if (!row) return NextResponse.json({ error: 'Not available yet' }, { status: 503 });

  if (action === 'request') return requestInstalments(session.id, row);

  // The keys decide which ESTO account a payer's instalment contract is with,
  // which is the same class of decision as the bank details: owner only.
  if ((await liveRole(session)) !== 'owner') {
    return NextResponse.json({ error: 'Only the account owner can change this' }, { status: 403 });
  }
  if (action === 'keys') return storeKeys(session.id, row, body);
  if (action === 'disconnect') return disconnect(session.id, row);

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}

async function requestInstalments(merchantId: string, row: Row) {
  const missing = missingForRequest(row);
  if (missing.length) {
    return NextResponse.json({ error: 'missing', missing }, { status: 422 });
  }

  if (!row.esto_requested_at) {
    await query('UPDATE merchants SET esto_requested_at = NOW() WHERE id = $1', [merchantId]);
  }

  // Once. Stamped only when the mail actually went, so a failed send is
  // retried by the next press instead of leaving a merchant who believes ESTO
  // was told and nobody was.
  let notified = !!row.esto_notified_at;
  if (!notified) {
    const backendUrl = process.env.BACKEND_URL;
    if (!backendUrl) {
      console.error('[esto] BACKEND_URL is not set - cannot announce the merchant');
    } else {
      try {
        const res = await fetch(`${backendUrl}/notify-esto-new-merchant`, {
          method: 'POST',
          headers: backendHeaders(),
          body: JSON.stringify({
            business_name: row.business_name,
            company_code: row.company_code,
            country: row.business_country,
            iban: row.iban,
            email: row.owner_email,
            phone: row.phone,
          }),
        });
        const out = await res.json().catch(() => null);
        if (out?.sent) {
          await query('UPDATE merchants SET esto_notified_at = NOW() WHERE id = $1', [merchantId]);
          notified = true;
        } else {
          console.error('[esto] announcement not sent', JSON.stringify(out));
        }
      } catch (err) {
        console.error('[esto] announcement failed', String(err));
      }
    }
  }

  return NextResponse.json({ ok: true, notified });
}

async function storeKeys(merchantId: string, row: Row, body: { shopId?: unknown; secretKey?: unknown } | null) {
  const shopId = String(body?.shopId ?? '').trim();
  const secretKey = String(body?.secretKey ?? '').trim();
  if (!shopId || !secretKey) {
    return NextResponse.json({ error: 'Both are required' }, { status: 400 });
  }

  const backendUrl = process.env.BACKEND_URL;
  if (!backendUrl) {
    console.error('[esto] BACKEND_URL is not set - cannot validate keys');
    return NextResponse.json({ error: 'Not configured' }, { status: 500 });
  }

  let check: { valid?: boolean; unreachable?: boolean; methods?: unknown[] };
  try {
    const res = await fetch(`${backendUrl}/validate-esto-keys`, {
      method: 'POST',
      headers: backendHeaders(),
      body: JSON.stringify({ shop_id: shopId, secret_key: secretKey, country: row.business_country }),
    });
    check = await res.json();
  } catch (err) {
    console.error('[esto] validation call failed', String(err));
    return NextResponse.json({ error: 'unreachable' }, { status: 502 });
  }

  if (check?.unreachable) return NextResponse.json({ error: 'unreachable' }, { status: 502 });
  if (!check?.valid) return NextResponse.json({ error: 'invalid' }, { status: 400 });

  await query(
    `UPDATE merchants
        SET esto_shop_id = $1, esto_secret_key = $2, esto_methods = $3,
            esto_requested_at = COALESCE(esto_requested_at, NOW())
      WHERE id = $4`,
    [shopId, secretKey, JSON.stringify(check.methods ?? []), merchantId]
  );
  return NextResponse.json({ ok: true, methods: check.methods ?? [] });
}

async function disconnect(merchantId: string, row: Row) {
  // Taking the keys away must also take the method off the checkout, or the
  // pay page would offer a button whose every press fails.
  const enabled = Array.isArray(row.enabled_methods)
    ? (row.enabled_methods as unknown[]).filter(m => m !== 'esto')
    : row.enabled_methods;
  await query(
    `UPDATE merchants
        SET esto_shop_id = NULL, esto_secret_key = NULL, esto_methods = NULL,
            enabled_methods = $2
      WHERE id = $1`,
    [merchantId, enabled === null || enabled === undefined ? null : JSON.stringify(enabled)]
  );
  return NextResponse.json({ ok: true });
}
