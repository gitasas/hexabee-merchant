import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { query, queryOne } from '@/lib/db';
import { aiOrigin } from '@/lib/ai-auth';
import { redirectMatches, resourceOk } from '@/lib/ai-oauth';

export const runtime = 'nodejs';

/** Checks the request, stores it, and hands the person to the consent page. */
export async function GET(req: NextRequest) {
  const origin = aiOrigin(req);
  const q = req.nextUrl.searchParams;
  const plain = (text: string, status = 400) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  // ⚠️ Until the app and its return address are proven, errors are shown here
  // and never redirected - otherwise this is an open redirect on our domain.
  const clientId = q.get('client_id') ?? '';
  const redirect = q.get('redirect_uri') ?? '';
  const client = await queryOne<{ redirect_uris: string[] }>('SELECT redirect_uris FROM ai_clients WHERE id = $1', [clientId]);
  if (!client) return plain('HexaBee: unknown application. Remove the connection in your assistant and add it again.');
  if (!redirectMatches(client.redirect_uris, redirect)) return plain('HexaBee: this return address was not registered.');

  const state = q.get('state');
  const back = (error: string) => {
    const u = new URL(redirect);
    u.searchParams.set('error', error);
    if (state) u.searchParams.set('state', state);
    u.searchParams.set('iss', origin);
    return NextResponse.redirect(u);
  };
  if (q.get('response_type') !== 'code') return back('unsupported_response_type');
  const challenge = q.get('code_challenge') ?? '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back('invalid_request');
  if (!resourceOk(q.get('resource'), origin)) return back('invalid_target');
  if ((state?.length ?? 0) > 4000) return back('invalid_request');

  const id = randomUUID();
  await query("DELETE FROM ai_auth_requests WHERE expires_at < now() - interval '1 day'");
  await query(
    `INSERT INTO ai_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes')`,
    [id, clientId, redirect, state, challenge]
  );
  return NextResponse.redirect(`${origin}/merchant/connect-ai/${id}`);
}
