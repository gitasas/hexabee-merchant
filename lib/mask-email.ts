/** "gytis@gmail.com" -> "g***@gmail.com". Never shows how long the name is. */
export function maskEmail(email: string): string | null {
  const m = /^([^@\s])[^@\s]*@([^@\s]+\.[^@\s]+)$/.exec((email || '').trim());
  return m ? `${m[1]}***@${m[2]}` : null;
}

export const EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;

/** The question exactly as shown. Stored with the request, as what they agreed to. */
export const LEAD_TEXT = {
  lt: {
    title: 'Ar ir jūs išrašote sąskaitas?',
    body: 'Jūsų klientai galėtų apmokėti taip pat greitai, kaip ką tik jūs.',
    button: 'Taip, parašykite man',
  },
  en: {
    title: 'Do you issue invoices too?',
    body: 'Your customers could pay as quickly as you just did.',
    button: 'Yes, write to me',
  },
} as const;
