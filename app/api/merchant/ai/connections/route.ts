import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/merchant-auth';
import { liveRole } from '@/lib/merchant-role';
import { query } from '@/lib/db';
import { aiOrigin } from '@/lib/ai-auth';
import { isUuid, openDrafts } from '@/lib/ai-drafts';

/** Connected assistants: an owner sees everybody's, others their own. */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const all = (await liveRole(session)) === 'owner';
  try {
    const [rows, drafts] = await Promise.all([
      query(
        `SELECT g.id, g.client_name, g.created_at, g.last_used_at, u.email
           FROM ai_grants g JOIN merchant_users u ON u.id::text = g.user_id::text
          WHERE g.merchant_id = $1 AND g.revoked_at IS NULL AND g.expires_at > now()
            AND ($2 OR g.user_id::text = $3) ORDER BY g.created_at DESC`,
        [session.id, all, session.userId ?? '']
      ),
      openDrafts(session.id),
    ]);
    return NextResponse.json({
      address: `${aiOrigin(req)}/mcp`, connections: rows,
      drafts: drafts.map(d => ({ id: d.id, name: d.input.payerName, amount_cents: d.amount_cents, status: d.status, list: d.input.list ?? null })),
    });
  } catch (err) {
    console.error('[ai/connections]', String(err));
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }
}

export async function DELETE(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const all = (await liveRole(session)) === 'owner';
  const rows = await query(
    `UPDATE ai_grants SET revoked_at = now()
      WHERE id = $1 AND merchant_id = $2 AND ($3 OR user_id::text = $4) AND revoked_at IS NULL RETURNING id`,
    [id, session.id, all, session.userId ?? '']
  );
  return rows.length ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'not_found' }, { status: 404 });
}
