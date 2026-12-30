import { queryOne } from '@/lib/db';
import { aiOrigin, CORS, openGrant, refreshGrant } from '@/lib/ai-auth';
import { knownAssistant, pkceMatches, resourceOk, sha256 } from '@/lib/ai-oauth';

export const runtime = 'nodejs';

const HEADERS = { ...CORS, 'Cache-Control': 'no-store' };

export async function POST(req: Request) {
  const bad = (error: string, status = 400) => Response.json({ error }, { status, headers: HEADERS });
  try {
    const origin = aiOrigin(req);
    const f = new URLSearchParams(await req.text());
    const clientId = f.get('client_id') ?? '';
    if (!clientId) return bad('invalid_client', 401);
    if (!resourceOk(f.get('resource'), origin)) return bad('invalid_target');

    if (f.get('grant_type') === 'refresh_token') {
      const t = await refreshGrant(f.get('refresh_token') ?? '', clientId, origin);
      return t ? Response.json(t, { headers: HEADERS }) : bad('invalid_grant');
    }
    if (f.get('grant_type') !== 'authorization_code') return bad('unsupported_grant_type');

    // Spent by the same statement that reads it, so a code works exactly once.
    const r = await queryOne<{ client_id: string; redirect_uri: string; code_challenge: string; merchant_id: string; user_id: string; name: string }>(
      `UPDATE ai_auth_requests a SET used_at = now()
         FROM ai_clients c
        WHERE a.code_hash = $1 AND a.used_at IS NULL AND a.code_expires_at > now() AND c.id = a.client_id
    RETURNING a.client_id, a.redirect_uri, a.code_challenge, a.merchant_id, a.user_id, c.name`,
      [sha256(f.get('code') ?? '')]
    );
    if (!r || r.client_id !== clientId) return bad('invalid_grant');
    if (f.has('redirect_uri') && f.get('redirect_uri') !== r.redirect_uri) return bad('invalid_grant');
    if (!pkceMatches(f.get('code_verifier') ?? '', r.code_challenge)) return bad('invalid_grant');
    const t = await openGrant({
      merchantId: r.merchant_id, userId: r.user_id, clientId,
      clientName: knownAssistant(r.redirect_uri) ?? r.name,
    }, origin);
    return Response.json(t, { headers: HEADERS });
  } catch (err) {
    console.error('[oauth/token]', String(err));
    return bad('temporarily_unavailable', 503);
  }
}
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
