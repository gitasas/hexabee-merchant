import { randomUUID } from 'node:crypto';
import { query } from '@/lib/db';
import { CORS } from '@/lib/ai-auth';
import { AI_SCOPE, redirectAllowed } from '@/lib/ai-oauth';

export const runtime = 'nodejs';
const PER_HOUR = 300;

/** RFC 7591. An assistant registers itself; this alone gives access to nothing. */
export async function POST(req: Request) {
  const bad = (error: string, status = 400) => Response.json({ error }, { status, headers: CORS });
  const raw = await req.text();
  if (raw.length > 20_000) return bad('invalid_client_metadata');
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return bad('invalid_client_metadata'); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(redirectAllowed)) return bad('invalid_redirect_uri');
  const name = (typeof body.client_name === 'string' ? body.client_name : '').replace(/[\p{C}<>]/gu, '').trim().slice(0, 80) || 'AI';
  const id = `hb_${randomUUID()}`;
  try {
    // Registrations nobody ever approved are dropped after a month.
    await query(`DELETE FROM ai_clients c WHERE created_at < now() - interval '30 days'
                  AND NOT EXISTS (SELECT 1 FROM ai_grants g WHERE g.client_id = c.id)`);
    const rows = await query(
      `INSERT INTO ai_clients (id, name, redirect_uris) SELECT $1, $2, $3::jsonb
        WHERE (SELECT count(*) FROM ai_clients WHERE created_at > now() - interval '1 hour') < $4 RETURNING id`,
      [id, name, JSON.stringify(uris), PER_HOUR]
    );
    if (!rows.length) return bad('temporarily_unavailable', 429);
  } catch (err) {
    console.error('[oauth/register]', String(err));
    return bad('temporarily_unavailable', 503);
  }
  return Response.json({
    client_id: id, client_name: name, redirect_uris: uris, client_id_issued_at: Math.floor(Date.now() / 1000),
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], scope: AI_SCOPE,
  }, { status: 201, headers: { ...CORS, 'Cache-Control': 'no-store' } });
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
