/**
 * Where to send an organiser after signing in, when they arrived by scanning a
 * ticket QR while signed out (2026-12-10), by connecting an AI assistant, or by
 * opening an invoice one prepared or a list of them (2026-12-30). Only these paths are ever
 * honoured, so the cookie cannot be used to redirect anyone elsewhere.
 */
export const RETURN_COOKIE = 'hb_return_to';
export const RETURN_PATH = /^\/merchant\/(tickets\/check|connect-ai|ai\/list|ai)\/[A-Za-z0-9-]{8,40}$/;

export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value) return null;
  let v = value;
  try { v = decodeURIComponent(value); } catch { return null; }
  return RETURN_PATH.test(v) ? v : null;
}
