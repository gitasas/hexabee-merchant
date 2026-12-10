/**
 * Ticket buyer contact checks (2026-12-10). One file for the pay page and
 * /api/payment/montonio, so the page never accepts what the route refuses.
 *
 * Phone: always stored international (+<country><number>). A local trunk
 * prefix is refused, not converted (Gytis's call): "8 612..." in Lithuania
 * and "0..." anywhere must be typed without it.
 *
 * Email: a disposable-mailbox domain is refused, because the ticket is sent
 * there. The list is hand-kept and covers the common services only; it is a
 * nudge, not a guarantee.
 */

export const PHONE_COUNTRIES = [
  { code: '+370', label: 'LT +370' },
  { code: '+371', label: 'LV +371' },
  { code: '+372', label: 'EE +372' },
  { code: '+48', label: 'PL +48' },
  { code: '+358', label: 'FI +358' },
  { code: '+44', label: 'GB +44' },
] as const;

export type PhoneCheck =
  | { ok: true; value: string }
  | { ok: false; error: 'phone_local_prefix' | 'phone_invalid' };

/** Builds the international number from the country picker and what was typed. */
export function composePhone(countryCode: string, typed: string): PhoneCheck {
  const raw = (typed || '').replace(/[\s()\-.]/g, '');
  if (raw.startsWith('+')) return checkIntlPhone(raw);       // typed in full
  if (raw.startsWith('00')) return checkIntlPhone('+' + raw.slice(2));
  if (raw.startsWith('0')) return { ok: false, error: 'phone_local_prefix' };
  if (countryCode === '+370' && raw.startsWith('8')) return { ok: false, error: 'phone_local_prefix' };
  return checkIntlPhone(countryCode + raw);
}

/** Server-side rule for the final string. */
export function checkIntlPhone(value: string): PhoneCheck {
  const v = (value || '').replace(/[\s()\-.]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(v)) return { ok: false, error: 'phone_invalid' };
  // +370 8..., +370 0..., +44 0... - the local prefix carried into the
  // international form, the most common way these numbers are mistyped.
  if (/^\+3708/.test(v) || /^\+(370|371|372|48|358|44)0/.test(v)) {
    return { ok: false, error: 'phone_local_prefix' };
  }
  return { ok: true, value: v };
}

const DISPOSABLE = new Set([
  'mailinator.com', 'mailinator.net', 'mailinator.org', 'guerrillamail.com', 'guerrillamail.net',
  'guerrillamail.org', 'guerrillamail.biz', 'guerrillamail.de', 'guerrillamailblock.com', 'sharklasers.com',
  'grr.la', 'pokemail.net', 'spam4.me', '10minutemail.com', '10minutemail.net', '10minutemail.co.uk',
  '10minemail.com', '20minutemail.com', 'temp-mail.org', 'temp-mail.io', 'tempmail.com', 'tempmail.net',
  'tempmail.dev', 'tempmailo.com', 'tempmail.plus', 'tempr.email', 'temp-mail.ru', 'tempinbox.com',
  'throwawaymail.com', 'trashmail.com', 'trashmail.de', 'trashmail.net', 'trashmail.io', 'trash-mail.com',
  'yopmail.com', 'yopmail.net', 'yopmail.fr', 'cool.fr.nf', 'jetable.org', 'jetable.fr.nf',
  'getnada.com', 'nada.email', 'dispostable.com', 'maildrop.cc', 'mailnesia.com', 'mailcatch.com',
  'mintemail.com', 'mohmal.com', 'emailondeck.com', 'fakeinbox.com', 'fakemail.net', 'fake-mail.net',
  'getairmail.com', 'airmail.cc', 'mytemp.email', 'tempail.com', 'spambox.us', 'spamgourmet.com',
  'mailnull.com', 'incognitomail.org', 'anonbox.net', 'burnermail.io', 'emailfake.com', 'emltmp.com',
  'moakt.com', 'moakt.cc', 'tmail.ws', 'tmpmail.org', 'tmpmail.net', 'tmails.net', 'inboxkitten.com',
  'mail.tm', 'mailto.plus', 'fexpost.com', 'fexbox.org', 'mailbox.in.ua', 'rover.info', 'chitthi.in',
  'dropmail.me', '10mail.org', 'emlpro.com', 'emlhub.com', 'linshiyouxiang.net', 'mail7.io',
  'harakirimail.com', 'mailpoof.com', 'discard.email', 'discardmail.com', 'spamex.com', 'mvrht.net',
  'spamdecoy.net', 'wegwerfmail.de', 'wegwerfmail.net', 'einrot.com', 'byom.de', 'mailforspam.com',
  'tempemail.net', 'tempemail.co', 'easytrashmail.com', 'boun.cr', 'deadaddress.com', 'kurzepost.de',
  'objectmail.com', 'proxymail.eu', 'rcpt.at', 'trbvm.com', 'uroid.com', 'zetmail.com', 'vomoto.com',
  'gufum.com', 'crazymailing.com', 'luxusmail.org', 'inboxbear.com', 'tempmailaddress.com', 'mailsac.com',
  'minuteinbox.com', 'emailtemporanea.net', 'correotemporal.org', 'xcoxc.com', 'mailtemp.info',
  'lroid.com', 'tempmail.us.com', 'disposablemail.com', 'spamfree24.org', 'nwytg.net', 'mailexpire.com',
  'shortmail.net', 'tempsky.com', 'throwam.com', 'hidemail.de', 'owlymail.com', 'mail-temp.com',
]);

export type EmailCheck = { ok: true; value: string } | { ok: false; error: 'email_invalid' | 'email_disposable' };

export function checkBuyerEmail(input: string): EmailCheck {
  const v = (input || '').trim().toLowerCase();
  if (v.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { ok: false, error: 'email_invalid' };
  const domain = v.split('@')[1];
  // A subdomain of a listed service counts too (e.g. x.mailinator.com).
  const parts = domain.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (DISPOSABLE.has(parts.slice(i).join('.'))) return { ok: false, error: 'email_disposable' };
  }
  return { ok: true, value: v };
}
