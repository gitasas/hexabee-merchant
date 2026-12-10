/**
 * Where to send an organiser after signing in, when they arrived by scanning a
 * ticket QR while signed out (2026-12-10). Only the ticket-check path is ever
 * honoured, so the cookie cannot be used to redirect anyone elsewhere.
 */
export const RETURN_COOKIE = 'hb_return_to';
const ALLOWED = /^\/merchant\/tickets\/check\/[A-Za-z0-9-]{8,40}$/;

export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value) return null;
  let v = value;
  try { v = decodeURIComponent(value); } catch { return null; }
  return ALLOWED.test(v) ? v : null;
}
