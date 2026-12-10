import { RETURN_COOKIE, safeReturnTo } from '@/lib/return-to';
import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { query, queryOne } from '@/lib/db';
import { createSession, sessionCookieOptions, parseRole } from '@/lib/merchant-auth';

export const runtime = 'nodejs';

type GoogleTokenResponse = { access_token?: string; error?: string };
type GoogleUserInfo = { email?: string; name?: string };

const STATE_COOKIE = 'google_oauth_state';

export async function GET(req: NextRequest) {
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ??
    (process.env.NODE_ENV !== 'production'
      ? `${req.nextUrl.protocol}//${req.headers.get('host')}`
      : null);

  if (!appUrl) {
    console.error('NEXT_PUBLIC_APP_URL must be set in production for Google OAuth');
    return NextResponse.json({ error: 'OAuth not configured' }, { status: 500 });
  }

  const loginUrl = `${appUrl}/merchant/login`;
  const code = req.nextUrl.searchParams.get('code');

  // CSRF check: state returned by Google must match the value set before redirect
  const returnedState = req.nextUrl.searchParams.get('state');
  const cookieState = req.cookies.get(STATE_COOKIE)?.value;
  if (!returnedState || !cookieState || returnedState !== cookieState) {
    return NextResponse.json({ error: 'Invalid OAuth state' }, { status: 401 });
  }

  if (!code || req.nextUrl.searchParams.get('error')) {
    return NextResponse.redirect(`${loginUrl}?error=oauth_cancelled`);
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return NextResponse.redirect(`${loginUrl}?error=oauth_not_configured`);
  }

  try {
    // Exchange code for access token
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `${appUrl}/api/merchant/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });

    const tokens = (await tokenRes.json()) as GoogleTokenResponse;

    if (!tokenRes.ok || !tokens.access_token) {
      console.error('GOOGLE_TOKEN_ERROR', tokens);
      return NextResponse.redirect(`${loginUrl}?error=oauth_failed`);
    }

    // Get user info
    const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });

    const userInfo = (await userRes.json()) as GoogleUserInfo;

    if (!userInfo.email) {
      return NextResponse.redirect(`${loginUrl}?error=no_email`);
    }

    const email = userInfo.email.toLowerCase();

    // Find or create merchant
    let merchant = await queryOne<{ id: string; email: string; user_id: string; role: string }>(
      `SELECT u.merchant_id AS id, u.email, u.id AS user_id, u.role
         FROM merchant_users u
         JOIN merchants m ON m.id = u.merchant_id
        WHERE u.email = $1 AND m.is_active = true`,
      [email]
    );

    if (!merchant) {
      // business_name is left NULL on purpose. Google gives us the *person's*
      // name, and everything payer-facing is built from business_name: the payee
      // on the pay page, the pay link slug, the QR, the BCC ledger address. A
      // school that signed up this way went live as a private individual's name
      // on invoices to parents, which reads as fraud - and nothing asked the
      // merchant, because the field already looked answered (2026-09-24).
      //
      // Onboarding asks for the real name, and isOnboardingComplete refuses to
      // call the setup finished until it has one. A plausible guess that is
      // never questioned is worse than an empty field.
      const merchantId = randomUUID();
      const rows = await query<{ id: string; email: string }>(
        `INSERT INTO merchants (id, email, password_hash, business_name, is_active, created_at)
         VALUES ($1, $2, NULL, NULL, true, NOW())
         RETURNING id, email`,
        [merchantId, email]
      );
      // Whoever signs up owns the account. password_hash stays NULL: they came
      // in through Google and have no password until they ask for one through
      // the reset link, which is allowed and gives them a second way in.
      const userId = randomUUID();
      await query(
        `INSERT INTO merchant_users (id, merchant_id, email, password_hash, role, accepted_at, created_at)
         VALUES ($1, $2, $3, NULL, 'owner', NOW(), NOW())`,
        [userId, merchantId, email]
      );
      merchant = rows[0] ? { ...rows[0], user_id: userId, role: 'owner' } : null;
    }

    if (!merchant) {
      return NextResponse.redirect(`${loginUrl}?error=db_error`);
    }

    const token = await createSession({
      id: merchant.id,
      email: merchant.email,
      userId: merchant.user_id,
      role: parseRole(merchant.role) ?? 'owner',
    });
    const returnTo = safeReturnTo(req.cookies.get(RETURN_COOKIE)?.value);
    const res = NextResponse.redirect(`${appUrl}${returnTo ?? '/merchant/dashboard'}`);
    if (returnTo) res.cookies.set(RETURN_COOKIE, '', { path: '/', maxAge: 0 });
    res.cookies.set(sessionCookieOptions(token));
    res.cookies.delete(STATE_COOKIE);
    return res;
  } catch (err) {
    console.error('GOOGLE_OAUTH_ERROR', err);
    return NextResponse.redirect(`${loginUrl}?error=server_error`);
  }
}
