import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { query, queryOne } from './db';
import { parseRole, type MerchantRole } from './merchant-auth';
import { ACCESS_SECONDS, AI_SCOPE, GRANT_DAYS, newSecret, sha256 } from './ai-oauth';

/** Tokens and connections of a merchant's AI assistant. Schema: hexabee-backend/app/main.py. */

const SECRET = new TextEncoder().encode(process.env.MERCHANT_JWT_SECRET);

/** The one public address of the MCP server and its authorization server. */
export function aiOrigin(req: Request): string {
  const set = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');
  if (set) return set;
  if (process.env.NODE_ENV === 'production') throw new Error('NEXT_PUBLIC_APP_URL must be set');
  return `http://${req.headers.get('host')}`;
}

/** No cookies are read by these endpoints, so any origin may call them. */
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate',
};

export type AiCaller = {
  grantId: string;
  merchantId: string;
  userId: string;
  role: MerchantRole;
  clientName: string;
  slug: string | null;
};

export async function accessToken(grantId: string, origin: string): Promise<string> {
  return new SignJWT({ kind: 'ai', gid: grantId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(origin)
    .setAudience(`${origin}/mcp`)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_SECONDS}s`)
    .sign(SECRET);
}

/**
 * Who is calling, or null.
 *
 * ⚠️ The connection, the person and the merchant are read on EVERY request.
 * Disconnecting an assistant, removing a user, changing their role or closing
 * the account therefore applies at once, not when the token runs out. There is
 * no fallback: if the row cannot be read, nobody is let in.
 */
export async function aiCaller(req: Request, origin: string): Promise<AiCaller | null> {
  const m = /^Bearer (.+)$/i.exec(req.headers.get('authorization') ?? '');
  if (!m) return null;
  let gid: string;
  try {
    const { payload } = await jwtVerify(m[1], SECRET, {
      algorithms: ['HS256'], issuer: origin, audience: `${origin}/mcp`,
    });
    if (payload.kind !== 'ai' || typeof payload.gid !== 'string') return null;
    gid = payload.gid;
  } catch { return null; }

  const row = await queryOne<{ merchant_id: string; user_id: string; role: string; client_name: string; slug: string | null }>(
    `UPDATE ai_grants g SET last_used_at = now()
       FROM merchant_users u, merchants m
      WHERE g.id = $1 AND g.revoked_at IS NULL AND g.expires_at > now()
        AND u.id::text = g.user_id::text AND u.merchant_id::text = g.merchant_id::text
        AND m.id::text = g.merchant_id::text AND m.is_active = true
  RETURNING g.merchant_id, g.user_id, u.role, g.client_name, m.slug`,
    [gid]
  );
  const role = parseRole(row?.role);
  if (!row || !role) return null;
  return { grantId: gid, merchantId: row.merchant_id, userId: row.user_id, role, clientName: row.client_name, slug: row.slug };
}

type Tokens = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string };

async function tokens(grantId: string, refresh: string, origin: string): Promise<Tokens> {
  return {
    access_token: await accessToken(grantId, origin),
    token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: AI_SCOPE,
  };
}

export async function openGrant(
  g: { merchantId: string; userId: string; clientId: string; clientName: string }, origin: string
): Promise<Tokens> {
  const id = randomUUID();
  const refresh = newSecret();
  await query(
    `INSERT INTO ai_grants (id, merchant_id, user_id, client_id, client_name, refresh_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))`,
    [id, g.merchantId, g.userId, g.clientId, g.clientName, sha256(refresh), GRANT_DAYS]
  );
  return tokens(id, refresh, origin);
}

/**
 * Trade a refresh token for a new pair. The old one works for two more minutes,
 * because assistants refresh from several places at once. After that, seeing it
 * again means somebody copied it, and the whole connection is closed.
 */
export async function refreshGrant(refresh: string, clientId: string, origin: string): Promise<Tokens | null> {
  const old = sha256(refresh);
  const next = newSecret();
  const row = await queryOne<{ id: string }>(
    `UPDATE ai_grants
        SET prev_refresh_hash = refresh_hash, refresh_hash = $3, rotated_at = now(),
            expires_at = now() + make_interval(days => $4)
      WHERE client_id = $2 AND revoked_at IS NULL AND expires_at > now()
        AND (refresh_hash = $1 OR (prev_refresh_hash = $1 AND rotated_at > now() - interval '2 minutes'))
  RETURNING id`,
    [old, clientId, sha256(next), GRANT_DAYS]
  );
  if (row) return tokens(row.id, next, origin);
  await query('UPDATE ai_grants SET revoked_at = now() WHERE prev_refresh_hash = $1 AND revoked_at IS NULL', [old]);
  return null;
}
