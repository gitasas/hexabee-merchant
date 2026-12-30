import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { query, queryOne } from '@/lib/db';
import { aiOrigin } from '@/lib/ai-auth';
import { knownAssistant, newSecret, sha256 } from '@/lib/ai-oauth';
import { isUuid } from '@/lib/ai-drafts';

type Req = { redirect_uri: string; state: string | null; name: string };
const read = (id: string) => queryOne<Req>(
  `SELECT a.redirect_uri, a.state, c.name FROM ai_auth_requests a JOIN ai_clients c ON c.id = a.client_id
    WHERE a.id = $1 AND a.expires_at > now() AND a.code_hash IS NULL AND a.used_at IS NULL`, [id]);

/** What the consent page shows. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  const r = isUuid(id) ? await read(id) : null;
  if (!r) return NextResponse.json({ error: 'expired' }, { status: 404 });
  const m = await queryOne<{ business_name: string | null }>('SELECT business_name FROM merchants WHERE id = $1', [session.id]);
  const known = knownAssistant(r.redirect_uri);
  return NextResponse.json({
    name: known ?? r.name, known: !!known, host: new URL(r.redirect_uri).host,
    email: session.email, business: m?.business_name ?? null,
  });
}

/** Allow or refuse. Answers with the address to go back to. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const origin = aiOrigin(req);
  // The press must come from our own page, not from a form on another site.
  if (req.headers.get('origin') !== origin) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { id } = await params;
  const { allow } = await req.json().catch(() => ({ allow: false }));
  const r = isUuid(id) ? await read(id) : null;
  if (!r) return NextResponse.json({ error: 'expired' }, { status: 404 });

  const u = new URL(r.redirect_uri);
  if (r.state) u.searchParams.set('state', r.state);
  u.searchParams.set('iss', origin);
  if (allow !== true) {
    await query('UPDATE ai_auth_requests SET used_at = now() WHERE id = $1', [id]);
    u.searchParams.set('error', 'access_denied');
    return NextResponse.json({ to: u.toString() });
  }
  // The operator looking at a merchant's account must not leave an assistant
  // connected to it, and a session with no person in it cannot be revoked.
  if (session.impersonatedBy || !session.userId) return NextResponse.json({ error: 'not_yours' }, { status: 403 });
  const code = newSecret();
  const done = await query(
    `UPDATE ai_auth_requests SET code_hash = $2, code_expires_at = now() + interval '5 minutes', merchant_id = $3, user_id = $4
      WHERE id = $1 AND code_hash IS NULL AND used_at IS NULL RETURNING id`,
    [id, sha256(code), session.id, session.userId]
  );
  if (!done.length) return NextResponse.json({ error: 'expired' }, { status: 404 });
  u.searchParams.set('code', code);
  return NextResponse.json({ to: u.toString() });
}
