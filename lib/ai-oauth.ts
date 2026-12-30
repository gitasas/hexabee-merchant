import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The rules for connecting a merchant's own AI assistant, with no database and
 * no framework in them, so `npm run verify:ai` can exercise the shipped code.
 *
 * Every assistant (Claude, ChatGPT, Gemini, Muse) speaks the same MCP
 * authorization: OAuth 2.1, public client, PKCE S256, self-registration.
 */

export const AI_SCOPE = 'invoices';
export const ACCESS_SECONDS = 60 * 60;
export const GRANT_DAYS = 60;

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const newSecret = () => randomBytes(32).toString('base64url');

/** RFC 7636, S256 only. `plain` is never accepted. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const got = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const want = Buffer.from(challenge);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Where an authorization code may be sent. https anywhere, or plain http on
 * this very computer (command-line clients). No fragment and no credentials.
 */
export function redirectAllowed(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 500) return false;
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && isLoopback(u.hostname);
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** Exact match; a loopback client may use a different port each time (RFC 8252). */
export function redirectMatches(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let a: URL;
  try { a = new URL(asked); } catch { return false; }
  if (a.protocol !== 'http:' || !isLoopback(a.hostname)) return false;
  return registered.some(r => {
    try {
      const u = new URL(r);
      return u.protocol === 'http:' && u.hostname === a.hostname && u.pathname === a.pathname && u.search === a.search;
    } catch { return false; }
  });
}

/**
 * ⚠️ An app names ITSELF when it registers, so "Claude" on the consent screen
 * proves nothing. The address the code goes to does. Only these hosts get the
 * assistant's name; everything else is shown as an unknown app with a warning.
 */
const KNOWN: [string, string][] = [
  ['claude.ai', 'Claude'], ['claude.com', 'Claude'],
  ['chatgpt.com', 'ChatGPT'], ['chat.openai.com', 'ChatGPT'],
  ['gemini.google.com', 'Gemini'],
  ['muse.ai', 'Meta Muse'], ['meta.ai', 'Meta AI'],
];

export function knownAssistant(redirectUri: string): string | null {
  try {
    const u = new URL(redirectUri);
    if (u.protocol !== 'https:') return null;
    return KNOWN.find(([h]) => u.hostname === h || u.hostname === `www.${h}`)?.[1] ?? null;
  } catch { return null; }
}

/** Some clients send the bare origin or a trailing slash. Anything else is another server. */
export function resourceOk(resource: string | null, origin: string): boolean {
  if (!resource) return true;
  const r = resource.replace(/\/$/, '');
  return r === origin || r === `${origin}/mcp`;
}
