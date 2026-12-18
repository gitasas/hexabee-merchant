import { NextRequest, NextResponse } from 'next/server';
import { getSession, isOwner } from '@/lib/merchant-auth';
import { liveRole } from '@/lib/merchant-role';
import { query, queryOne } from '@/lib/db';

type MerchantRow = {
  id: string;
  email: string;
  business_name: string | null;
  iban: string | null;
  sort_code: string | null;
  account_number: string | null;
  slug: string | null;
  stripe_account_id: string | null;
  stripe_account_id_live: string | null;
  business_country: string | null;
  business_currency: string | null;
  fee_mode: string | null;
  reminders_enabled: boolean | null;
  reminder_max: number | null;
  reminder_interval_days: number | null;
  payment_rail: string | null;
  company_code: string | null;
  monthly_payments_estimate: number | null;
  phone: string | null;
  pos_fee_payer_max: string | null;
  montonio_configured: boolean;
  montonio_sandbox: boolean;
  onboarding_country_set: boolean | null;
};

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // monthly_payments_estimate and phone arrive with a backend migration, and
  // this query runs on every portal page load. If this app ships first the
  // columns are not there yet and the whole portal 500s, so the two are dropped
  // to NULL on a missing-column error rather than taking the app down with
  // them. Same shape as /api/merchant/invoices, for the same reason.
  const select = (withNew: boolean) =>
    `SELECT id, email, business_name, iban, sort_code, account_number, slug,
            stripe_account_id, stripe_account_id_live, business_country,
            business_currency, fee_mode, reminders_enabled, reminder_max, reminder_interval_days, payment_rail, company_code,
            ${withNew ? 'monthly_payments_estimate, phone, pos_fee_payer_max' : 'NULL::integer AS monthly_payments_estimate, NULL::text AS phone, NULL::numeric AS pos_fee_payer_max'},
            onboarding_country_set,
            -- Whether the Montonio store is wired up. Never the keys themselves,
            -- even to the merchant: they are set by the operator, and echoing a
            -- secret back is how it ends up in a screenshot or a support thread.
            ((montonio_access_key IS NOT NULL AND montonio_secret_key IS NOT NULL) OR montonio_sandbox IS TRUE) AS montonio_configured,
            montonio_sandbox IS TRUE AS montonio_sandbox
     FROM merchants WHERE id = $1`;

  let merchant: MerchantRow | null;
  try {
    merchant = await queryOne<MerchantRow>(select(true), [session.id]);
  } catch (err) {
    if (!/monthly_payments_estimate|phone/.test(String(err))) throw err;
    console.warn('[merchant/profile] new columns missing - backend deploy pending, serving without them');
    merchant = await queryOne<MerchantRow>(select(false), [session.id]);
  }

  if (!merchant) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Who is signed in, so the portal can hide what it would refuse anyway.
  // Derived from the session, not stored on the row - the merchant has several
  // people now and the row describes the company.
  const role = await liveRole(session);

  // Whether this environment lets a merchant skip their own keys and run on
  // HexaBee's sandbox store. On only on staging; a production merchant on our
  // store would be HexaBee holding their money, which SEIS forbids.
  const montonioSandboxAvailable = process.env.MONTONIO_SANDBOX_ONBOARDING === 'true';

  const template = await queryOne<{ filename: string; created_at: string }>(
    'SELECT filename, created_at FROM merchant_templates WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT 1',
    [session.id]
  );

  // The BCC ledger domain, so the Gmail extension can build the address rather
  // than hardcode it. It is deliberately only here, behind the session: the
  // address accepts mail that writes rows into this merchant's ledger, and slugs
  // are public, so publishing the domain would let anyone file invoices into
  // anyone's ledger. Serving it from the server also means the eventual move off
  // the Resend-managed domain needs no new extension release.
  const inboundDomain = process.env.NEXT_PUBLIC_INBOUND_DOMAIN || 'in.hexabee.buzz';

  return NextResponse.json({
    ...merchant,
    template: template ?? null,
    montonio_sandbox_available: montonioSandboxAvailable,
    inbound_domain: inboundDomain,
    role,
    // The address this person signed in with - not merchants.email, which is
    // history. Onboarding shows it so someone who already has an account under
    // another address sees at once that they are in the wrong one.
    login_email: session.email,
  });
}

// Turn a business name into a URL-safe slug: lowercase, strip diacritics
// (Lithuanian ąčęėįšųūž → aceeisuuz and other Latin marks via NFKD), collapse
// non-alphanumerics to single hyphens, trim, cap at 40 chars.
const SLUG_EXTRAS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l' };

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[ßæœøđðþł]/g, ch => SLUG_EXTRAS[ch])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

async function generateUniqueSlug(businessName: string, merchantId: string): Promise<string> {
  const base = slugify(businessName) || `merchant-${Math.random().toString(36).slice(2, 8)}`;
  const rows = await query<{ slug: string }>(
    'SELECT slug FROM merchants WHERE (slug = $1 OR slug LIKE $2) AND id != $3',
    [base, `${base}-%`, merchantId]
  );
  const taken = new Set(rows.map(r => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === '23505';
}

export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { businessName, iban, sortCode, accountNumber, slug, businessCountry, businessCurrency, feeMode, remindersEnabled, companyCode, monthlyPaymentsEstimate, phone, posFeePayerMax, reminderMax, reminderIntervalDays } = await req.json();

  if (feeMode !== undefined && feeMode !== 'merchant' && feeMode !== 'payer') {
    return NextResponse.json({ error: 'Invalid feeMode' }, { status: 400 });
  }

  if (remindersEnabled !== undefined && typeof remindersEnabled !== 'boolean') {
    return NextResponse.json({ error: 'Invalid remindersEnabled' }, { status: 400 });
  }
  // How many reminders and how far apart. Bounded here as well as in the
  // backend: a value Postgres would reject throws at the driver and loses the
  // whole save, taking a legitimate change down with it.
  for (const [name, v, hi] of [['reminderMax', reminderMax, 10], ['reminderIntervalDays', reminderIntervalDays, 365]] as const) {
    if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 1 || v > hi)) {
      return NextResponse.json({ error: `Invalid ${name}` }, { status: 400 });
    }
  }

  if (businessName !== undefined && businessName !== null && typeof businessName !== 'string') {
    return NextResponse.json({ error: 'Invalid businessName' }, { status: 400 });
  }

  if (slug !== undefined && slug !== null && typeof slug !== 'string') {
    return NextResponse.json({ error: 'Invalid slug' }, { status: 400 });
  }

  // Bank details are written only when the request carries them. The toggles
  // (fee mode, reminders) PUT a single field to this same route, and until
  // 2026-09-11 that wiped the IBAN and sort code every time - `iban = $2` with
  // nothing sent is `iban = NULL`.
  const touchesBank = iban !== undefined || sortCode !== undefined || accountNumber !== undefined;

  // ⚠️ The one permission where getting it wrong sends money somewhere else.
  // Staff run the invoicing - uploading, sending, chasing - and none of that
  // needs the bank details, the fee settings or the pay-link slug. A staff
  // account that could change where the money lands would make a phished
  // password into a redirected payout, so these stay with the person who owns
  // the account (2026-10-05).
  const ownerOnly =
    touchesBank ||
    feeMode !== undefined ||
    slug !== undefined ||
    businessCountry !== undefined ||
    businessCurrency !== undefined ||
    // The business name is not cosmetic: it is the payee a customer sees on the
    // pay page and the receipt, and the slug, pay link, QR and BCC address are
    // all built from it. A school once went live under a private individual's
    // name on invoices to parents, which reads as fraud - so changing who the
    // money appears to be for belongs with the owner, like the bank details.
    businessName !== undefined;

  // Onboarding PUTs this same route, so an unfinished account would block a
  // staff member there. It cannot happen: Settings redirects to onboarding
  // until it is complete, so nobody can invite anyone before finishing it.

  if (ownerOnly && !isOwner(session)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // The IBAN is stored the way it is compared: no spaces, upper case. The
  // extension's preview looks a merchant up by the IBAN on the invoice, and a
  // merchant who typed it with spaces was never found.
  const normalisedIban = typeof iban === 'string' ? iban.replace(/\s+/g, '').toUpperCase() : null;
  if (normalisedIban && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(normalisedIban)) {
    return NextResponse.json({ error: 'Invalid IBAN' }, { status: 400 });
  }
  // On the Montonio rail the IBAN is not decoration: it is how the extension
  // finds the merchant, and what a payer paying manually is told to send to.
  if (
    touchesBank &&
    typeof businessCountry === 'string' &&
    MONTONIO_COUNTRIES.has(businessCountry.toUpperCase()) &&
    !normalisedIban
  ) {
    return NextResponse.json({ error: 'IBAN is required' }, { status: 400 });
  }

  if (slug) {
    const existing = await queryOne(
      'SELECT id FROM merchants WHERE slug = $1 AND id != $2',
      [slug.toLowerCase(), session.id]
    );
    if (existing) {
      return NextResponse.json({ error: 'Slug already taken' }, { status: 409 });
    }
  }

  // Auto-generate a slug from the business name when the merchant has none yet
  // (onboarding, or setting the name later in Settings). Never overwrites an
  // existing slug - COALESCE below keeps the current value when $5 is null.
  let autoSlug: string | null = null;
  let nameForSlug: string | null = null;
  if (!slug) {
    const current = await queryOne<{ slug: string | null; business_name: string | null }>(
      'SELECT slug, business_name FROM merchants WHERE id = $1',
      [session.id]
    );
    nameForSlug = (typeof businessName === 'string' && businessName.trim() ? businessName : current?.business_name) ?? null;
    if (current && !current.slug && nameForSlug) {
      autoSlug = await generateUniqueSlug(nameForSlug, session.id);
    }
  }

  // The rail follows the country. It is stored rather than derived because the
  // admin can set it directly and the webhook reads it, but a merchant who moves
  // their business to the UK has moved off Montonio whether or not anything else
  // knows: leaving the old rail in place kept showing them Montonio's methods on
  // a checkout no UK payer could use.
  //
  // One exception, in the SQL below: a Baltic merchant who is taking payments
  // through Stripe and has no Montonio store yet stays on Stripe. That is the
  // documented way to start - "on the Stripe rail immediately, switched once
  // Montonio approves" - and flipping them on a Settings save would turn a
  // working checkout into one with no buttons. The other direction always
  // switches: Montonio does not serve UK payers, so a merchant moving to GB has
  // no working rail until Stripe is connected, and the onboarding guard says so.
  const railForCountry =
    typeof businessCountry === 'string' && businessCountry
      ? (MONTONIO_COUNTRIES.has(businessCountry.toUpperCase()) ? 'montonio' : 'stripe')
      : null;

  for (let attempt = 0; ; attempt++) {
    try {
      await query(
        `UPDATE merchants
         SET business_name = COALESCE($1, business_name),
             iban = CASE WHEN $13 THEN $2 ELSE iban END,
             sort_code = CASE WHEN $13 THEN $3 ELSE sort_code END,
             account_number = CASE WHEN $13 THEN $4 ELSE account_number END,
             slug = COALESCE($5, slug),
             business_country = COALESCE($6, business_country),
             business_currency = COALESCE($7, business_currency),
             -- The first time a merchant answers the country question with a
             -- Montonio country, the fee lands on the payer. Every outreach
             -- letter we send says "costs you nothing, the payer adds EUR 0.49",
             -- and the column default ('merchant') gave the opposite - the
             -- merchant absorbing EUR 0.49 without ever being asked. Only on
             -- that first answer: after it, the merchant's own toggle wins, and
             -- an explicit feeMode in this same request wins over both.
             fee_mode = COALESCE(
               $8,
               CASE
                 WHEN $14::boolean AND onboarding_country_set IS NOT TRUE THEN 'payer'
                 ELSE fee_mode
               END
             ),
             reminders_enabled = COALESCE($9, reminders_enabled),
             -- COALESCE, so a save that does not mention them leaves them be.
             -- ⚠️ NULL here means "not mentioned", not "use the default" - the
             -- merchant clearing a box back to the default is not a case this
             -- screen offers, because a number they can see is better than a
             -- blank that silently means three.
             reminder_max = COALESCE($18, reminder_max),
             reminder_interval_days = COALESCE($19, reminder_interval_days),
             company_code = COALESCE($10, company_code),
             -- Asked at onboarding and sent on with the partner announcement.
             -- COALESCE like every other field here: a settings save that does
             -- not carry them must not wipe what onboarding collected.
             monthly_payments_estimate = COALESCE($15, monthly_payments_estimate),
             phone = COALESCE($16, phone),
             -- Not COALESCE: '' is how Settings clears the threshold, and a
             -- merchant must be able to turn this off again. $17 is null when
             -- the request does not mention it at all.
             pos_fee_payer_max = CASE
               WHEN $17::text IS NULL THEN pos_fee_payer_max
               WHEN $17::text = '' THEN NULL
               ELSE $17::numeric
             END,
             -- Answering the country question is what marks it answered. The
             -- column exists because business_country has a 'GB' default and so
             -- can never distinguish a real answer from an untouched row.
             onboarding_country_set = CASE WHEN $6::text IS NOT NULL THEN TRUE ELSE onboarding_country_set END,
             payment_rail = CASE
               WHEN $12 = 'montonio'
                    AND stripe_account_id IS NOT NULL
                    AND montonio_access_key IS NULL
                    AND montonio_sandbox IS NOT TRUE
                 THEN payment_rail
               ELSE COALESCE($12, payment_rail)
             END
         WHERE id = $11`,
        [
          businessName ?? null,
          normalisedIban || null,
          sortCode ?? null,
          accountNumber ?? null,
          slug?.toLowerCase() ?? autoSlug,
          businessCountry ?? null,
          businessCurrency ?? null,
          feeMode ?? null,
          remindersEnabled ?? null,
          companyCode ?? null,
          session.id,
          railForCountry,
          touchesBank,
          railForCountry === 'montonio',
          Number.isFinite(Number(monthlyPaymentsEstimate)) && monthlyPaymentsEstimate !== null
            ? Math.max(0, Math.round(Number(monthlyPaymentsEstimate)))
            : null,
          typeof phone === 'string' && phone.trim() ? phone.trim() : null,
          posFeePayerMax === undefined || posFeePayerMax === null
            ? null
            : String(posFeePayerMax) === ''
              ? ''
              : Number.isFinite(Number(posFeePayerMax)) && Number(posFeePayerMax) > 0
                ? String(Number(posFeePayerMax))
                : null,
          reminderMax ?? null,
          reminderIntervalDays ?? null,
        ]
      );
      await notifyPartnerIfBaltic(session.id);
      break;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Raced on the unique slug index: regenerate for auto slugs, 409 for manual ones.
      if (autoSlug && nameForSlug && attempt < 3) {
        autoSlug = await generateUniqueSlug(nameForSlug, session.id);
        continue;
      }
      return NextResponse.json({ error: 'Slug already taken' }, { status: 409 });
    }
  }

  return NextResponse.json({ success: true });
}

/**
 * Tell Montonio's partner contact that a Baltic merchant is ready for KYC.
 *
 * Their team can be briefed with the company name and code before the merchant
 * registers, which is what shortens the wait - but only if it happens the moment
 * the form is submitted rather than whenever someone remembers. `kyc_notified_at`
 * keeps it to once; a merchant editing their profile is not news.
 *
 * Best-effort on purpose: a merchant's profile save must not fail because an
 * announcement could not be sent.
 */
const MONTONIO_COUNTRIES = new Set(['EE', 'LV', 'LT', 'FI', 'PL']);

async function notifyPartnerIfBaltic(merchantId: string) {
  try {
    const m = await queryOne<{
      business_name: string | null;
      email: string;
      company_code: string | null;
      business_country: string | null;
      monthly_payments_estimate: number | null;
      phone: string | null;
      kyc_notified_at: string | null;
    }>(
      `SELECT business_name, email, company_code, business_country,
              monthly_payments_estimate, phone, kyc_notified_at
       FROM merchants WHERE id = $1`,
      [merchantId]
    );
    if (!m || m.kyc_notified_at) return;
    if (!m.business_country || !MONTONIO_COUNTRIES.has(m.business_country)) return;
    if (!m.business_name || !m.company_code) return;

    const backendUrl = process.env.BACKEND_URL;
    if (!backendUrl) return;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.BACKEND_API_TOKEN) headers['X-Backend-Token'] = process.env.BACKEND_API_TOKEN;

    const res = await fetch(`${backendUrl}/notify-partner-new-merchant`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        business_name: m.business_name,
        email: m.email,
        company_code: m.company_code,
        country: m.business_country,
        // Passed on when present, but deliberately not required: an
        // announcement missing a number is worth far more than a merchant who
        // is never announced at all and sits waiting with nobody told.
        monthly_payments_estimate: m.monthly_payments_estimate,
        phone: m.phone,
      }),
    });
    const out = await res.json().catch(() => null);
    // Only mark it done if it actually went, so an unconfigured environment does
    // not silently swallow the one announcement a merchant gets.
    if (out?.sent) {
      await query('UPDATE merchants SET kyc_notified_at = NOW() WHERE id = $1', [merchantId]);
    }
  } catch (err) {
    console.error('[profile] partner notification failed', String(err));
  }
}
