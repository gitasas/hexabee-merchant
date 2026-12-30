# hexabee-merchant - agent context

Next.js app serving two audiences from one codebase:

- **Merchant portal** - `app/(merchant-portal)/merchant/*` at merchant.hexabee.buzz
- **Public checkout** - `app/pay/*`, `app/pay-preview` at checkout.hexabee.buzz

Part of the HexaBee project (see the parent repo's `CLAUDE.md` for the whole
architecture). This is a **separate GitHub repo**: commit and push here as well.
`main` = production, `staging` = staging (`git push origin main:staging`).

Keep this file current when you add a feature or learn a non-obvious rule.

## Pages

Portal (all require a merchant session): `dashboard`, `invoices`,
`payment-links`, `payment_methods`, `settings`, plus `login`, `register`,
`onboarding`. Portal chrome (sidebar/topbar/tabbar) lives in `PortalShell.tsx`
- add new nav links to its `NAV` array (and a label to both languages in
`i18n.tsx`). **Chrome is applied by the `(portal)` route-group layout, never
by pathname branching** - layouts are not re-rendered on client-side
navigation, so a pathname branch leaves stale chrome after login/logout (this
bug shipped once). New authenticated portal pages go inside
`merchant/(portal)/`; bare pages (auth, onboarding) stay outside the group.

**Settings is one page per section, not one sheet (2026-10-19).** It was a
single 1,700-line component rendering nine cards: **4,934px tall at 1440x900,
5.5 screens, and 6,794px on a phone, 8.4 screens.** The Tele2 key field sat
3.7 screens down on a desktop and 5.6 on a phone, which is why a merchant on
a call could not find it; three buttons on that page all read "Save settings"
and each saved something different.

- `settings/sections.ts` is the ordered list, read by the sub-nav, the index
  and the back link. **Slugs are English while labels translate** - a slug is
  an address that gets bookmarked and pasted to a merchant ("open this and
  paste the key there"), so it must not change with the language toggle.
- Six sections: `business`, `connections`, `sending`, `links`, `options`,
  `team`. Each fetches what it needs rather than sharing one giant state.
- **The section menu lives in `PortalShell`'s own sidebar, nested under
  Settings and shown only while Settings is open.** Not a second column
  beside the content - two menus on one screen is two places to look for the
  same thing - and not always expanded, which would make the shortest list in
  the portal the longest. On a phone the sidebar is a five-icon tab bar with
  no room to nest, so the index page is the menu and `.hb-backlink` is the
  way out of a section.
- **The index carries the status chips** - can I take a payment, can I send a
  text - because that answer used to require scrolling through three separate
  cards. The payment chip asks the merchant's **rail**, never Stripe alone.
- ⚠️ **Yellow means "something still needs doing".** `hb-btn primary` is used
  only while a task is unfinished: no Tele2 key yet, or a field differing
  from what is stored. A form that is already filled in gets a plain button,
  which is also how the colour answers "have I got unsaved changes?" - a
  question none of these pages could answer before. Buttons stay **enabled**
  when clean; pressing one simply saves the same values.
- **Tele2 credentials sit with the Montonio keys under `connections`**, not
  because both are "API keys" - grouping by technical kind is how a page ends
  up making sense only to whoever built it - but because both are the same
  job: a one-time setup, by the owner, pasted from a third party, that either
  works or does not. The SMS **message text** is daily work and stays in
  `sending`, which carries a status line and a link when no key is stored.

**The portal is bilingual (EN/LT).** All merchant-facing UI strings live in
`app/(merchant-portal)/i18n.tsx` (`useLang()` hook, `LangProvider` wraps every
branch of `merchant/layout.tsx`, `LangToggle` renders the EN|LT switcher).
Never hardcode English text in a portal page - add the string to **both** the
`en` and `lt` dictionaries (`lt` is typed as `Dict = typeof en`, so a missing
key fails the build). Counts use the `ltPlural` helper; dates use `t.locale`.
The choice persists in `localStorage` (`hb_lang`) and defaults to LT for
Lithuanian browsers.

The **public checkout is bilingual too**, with its own payer-facing dictionary
in `app/pay/i18n.tsx` (`usePayLang`, `PayLangProvider`, `PayLangToggle` - the
toggle is self-styled because the public pages load no portal CSS). It covers
`/pay/[slug]` (invoice, POS and payment-link screens), `/pay/success`,
`/pay/failed`, `/payment-success` and `/pay-preview`, and shares the `hb_lang`
storage key. **The downloadable PDF receipt follows the toggle too** (fixed
2026-09-23) - it was English on every payment until then, whatever the payer had
selected, because jsPDF's built-in fonts are WinAnsi and could not render
Lithuanian diacritics or the euro sign. **`lib/pdf-font.ts`** embeds a subset of
Noto Sans (it lived in `app/payment-success/` until 2026-10-29, when the issued
invoice became its second caller); its header documents the regeneration command and
the jsPDF trap that made an earlier subset fail to load. **`npm run
verify:receipt-font` proves the font still works** - jsPDF parses an embedded TTF
inside a PubSub handler and swallows whatever it throws, so a broken font passes
`addFont`, passes the build, and dies on the payer's first click. The page now
falls back to ASCII on Helvetica if that ever happens, and says so in the console.
Receipt strings live under `t.receipt`, separate from `t.successPage`, because a
printed document says different things than a screen - and because ✓ has no glyph
in Noto Sans, so the PDF spells its status out in words.

Public: `/pay/[slug]` (invoice payment; `?mode=pos` QR screen, `?pl=` payment
link, `?r=`/`?a=` prefill, `?payload=` from the Gmail extension),
`/pay/success`, `/pay/failed`, `/payment-success`, `/pay-preview`.

## How the pay page fills its fields

Priority: dropped-PDF result → `?a=`/`?r=` URL params → ledger lookup by
reference (`/api/pay/[slug]/invoice-lookup`) → manual entry. A PDF-derived
amount is never overwritten by the lookup. If the invoice IBAN differs from the
merchant's registered one, the payer sees a mismatch warning.

⚠️ **"Your bank will show X" is load-bearing, not decorative - it was removed
on 2026-11-02 and restored the same day (2026-11-02).** The field it sits under
is labelled "payment purpose", and these invoices instruct the payer to quote
one. Without the note the payer sees an invoice number in a field their invoice
told them to fill differently, so **they stop and never press pay**. That is
the whole reason `invoice-lookup` serves `payment_purpose` from a public
endpoint even though references are guessable and the line names a child: an
unpaid invoice is worse than disclosing, to someone who guessed a reference, a
line already printed on the invoice that payer holds. Gytis's call. If the
exposure ever has to go, change **enumeration** (rate-limit the route, or make
references unguessable) - never the `use_invoice_payment_purpose` gate, never a
masked purpose, and never payer verification, which would break every `?r=` SMS
link since those recipients have no email to verify with.

⚠️ **The two sources of that line are gated in two different places, and the
PDF one was not gated at all until 2026-11-02.** `purposeFromLedger` arrives
already filtered, because `invoice-lookup` reads the column and sends null when
the flag is off. `purposeFromPdf` is whatever the payer's own file said, so it
must be filtered **on this page** - and it never was, because the page could
not ask: `/api/pay/[slug]` did not return the flag. For every merchant whose
payments carry the reference, the line was therefore false, and had been since
the feature shipped. That route now returns `uses_invoice_purpose`. Keep both
gates. `purposeFromPdf` is still *sent* to `/api/payment/montonio` regardless,
which is correct - on that path the payer's own file is the only source the
ledger cannot supply, and the route applies the same flag before using it.

**Per-invoice currency** (multi-currency merchants, e.g. UK + Baltic clients):
resolution order is payer PDF → BCC-ledger invoice matched by reference →
`?c=` template param → merchant default. Methods and fees follow the resolved
currency automatically; single-currency merchants only ever hit the default.

**Stripe payments must never require the merchant IBAN** - it is display-only.
The Connect account is resolved server-side from the slug in
`/api/payment/stripe`; the client must not send it.

## Operator view - "open as merchant" (2026-11-28)

`/api/merchant/auth/impersonate?t=` spends a token the admin backend issued
(`/api/plugin/merchant/impersonation/consume`) and signs a **one-hour owner
session** with `impersonatedBy` = the admin's email. `PortalShell` renders a
red banner whenever that field is set. Never lengthen the session to the
normal seven days, and never drop the banner: the operator is acting on a real
merchant's real data.

## AI assistants - the MCP server (2026-12-30)

`/mcp` lets a merchant connect their own assistant (Claude, ChatGPT, Gemini,
Meta Muse). One server for all of them: OAuth 2.1, public client, PKCE S256,
self-registration (`/oauth/*`, `/.well-known/oauth-*`). Rules in
`lib/ai-oauth.ts` (`npm run verify:ai`), tokens in `lib/ai-auth.ts`, tools in
`lib/ai-tools.ts`. Tables `ai_*` are created by the backend's `main.py`.

- **An assistant reads and prepares; a person sends.** `prepare_invoice` stores
  an `ai_drafts` row and returns a link; `/merchant/ai/<id>` shows the PDF and
  its button allocates the number, issues and emails. Asking inside the chat is
  not enough: an assistant can be told to skip the question by text it reads.
  Never add a tool that sends, marks paid, deletes or touches bank details.
- **The letter is chosen on that page** (`lib/ai-letter.ts`): the assistant's
  wording, the merchant's template or the standard one, editable for this one
  invoice. What was on screen is what goes out; only `{invoice}` is still open.
- **A list (`prepare_invoices`) is ordinary drafts sharing `input.list`**, sent
  one by one from `/merchant/ai/list/<id>` through the single-invoice route, so
  an interrupted send continues. A likely duplicate starts unticked.
- **`payment_purpose` must be asked** where the merchant's bank payments carry
  it (`use_invoice_payment_purpose`); elsewhere they carry the invoice number
  and the field is hidden, as in the invoice form.
- **`prepare_payment_link` creates nothing**: it stores the fields and the
  ordinary form opens filled in (`/merchant/payment-links?ai=<id>`).
- **Spreadsheets are not retyped by an assistant.** It points to
  `/merchant/invoices/issue`, which reads the file and checks the totals.
- Issuing goes through `lib/issue-manual.ts`, shared with `issue-one`.
- **The connection, the person's role and the merchant are read on every
  request**, so disconnecting or removing somebody applies at once. An
  administrator gets counts without totals, as in the portal.
- An app names itself when it registers, so the consent page trusts only the
  return ADDRESS (`knownAssistant`); others are shown as unknown, with a warning.
- Payers' emails and phones are never returned to an assistant (masked at most).
- A failed read is an error, never an empty list.

## Fee mode

`merchants.fee_mode` (`merchant` | `payer`) drives POS, the static pay link and
invoice payments; payment links carry their own choice, baked into the amount at
creation - never gross up a payment-link amount again. Gross-up must mirror
`calculateHexabeeFee` in the parent repo's `index.js`: standard tier 2% + 20
minor units (GBP) / 2.9% + 25 (other currencies); iDEAL, bank transfer and
Pay by Bank 1% of the amount with a 50-minor-unit minimum; BNPL
(Klarna/Afterpay/Billie) 6.9% + 30 minor units.

The 1% tier is `PCT_MIN_METHODS` in `app/pay/[slug]/page.tsx` - it must stay in
sync with the matching branch of `calculateHexabeeFee`. A method priced there
but missing from the set gets grossed up at the card rate, so the payer is
overcharged while the badge shows 1%.

**The accounting export and the dashboard count the Montonio platform fee.**
Every paid Montonio payment carries HexaBee's €0.39, invoiced monthly rather
than deducted; both report it so the merchant has something to reconcile the
invoice against (both reported 0 until 2026-09-11). The export's `Fee billing`
column says `deducted` (Stripe) or `invoiced monthly` (Montonio) because `Net`
means "what landed" on one rail and "what you keep after our invoice" on the
other. `merchant_payments.payer_fee` records what the payer was charged on top
(€0.49 or €0.39 by fee mode), so `Invoice amount` = `Gross` − `Payer fee` is
exact; on Stripe those two columns stay blank rather than guess at a gross-up.

**Some merchants are charged €0.369 per bank payment** (`merchants.absorb_montonio_vat`,
set by the operator): Montonio adds VAT to its €0.10 and they cannot reclaim it.
`lib/hexabee-fee.ts` holds the portal's copy of the price and
`npm run verify:hexabee-fee` pins it to the figures our invoices use. An
already invoiced month keeps the price it was invoiced at. The CSV prints three
decimals on those rows so that a month adds up to the invoice.

**Fee mode applies on the Montonio rail too**, and none of the above maths does.
There the fee is flat, it is €0.49, and `/api/payment/montonio` decides - nowhere
else - whether the payer is charged it at all:

- `fee_mode = 'payer'` → the payer pays the invoice **+ €0.49**.
- `fee_mode = 'merchant'` → the payer pays the invoice and **nothing else**.

HexaBee invoices the merchant €0.39 per paid invoice monthly either way, and
Montonio invoices them €0.10, so the setting never touches our revenue - only
whether the merchant already collected it from the payer. **Corrected 2026-09-24:**
until then the payer was charged €0.39 even in merchant mode, so "I cover the fee"
still put a fee on the customer's screen. The route re-reads the payment link server-side rather
than trusting the browser, because the amount charged must not be decidable there.
Nothing is baked into a Montonio amount, so a fixed-amount link stores the invoice
amount and the pay page must never gross it up. Three checkout surfaces display the
total and all three go through `montonioFee()` in `app/pay/[slug]/page.tsx`
(pay-link screen, POS screen, invoice screens) - the number on the button has to be
the number the route charges.

**The counter fee can differ from the invoice fee (2026-09-30).**
`merchants.pos_fee_payer_max` is an amount above which the merchant absorbs the
€0.49 rather than the customer, and it applies to **POS and tap payments only**.
`montonioCounterFee()` in `app/pay/methods.ts` is the display side and mirrors
the branch in `/api/payment/montonio` exactly; `montonioFee()` stays for
invoices and payment links, which ignore the threshold. Four callers had to
move: the till screen (recomputed as the operator types, or it would quote a fee
the payment will not charge), `/api/pos/request`, `/api/pos/tap/[slug]`, and
`/api/pay/[slug]`, which now returns the threshold so the till can quote at all.
Varying by amount is legal where varying by method is not - see the parent
repo's `CLAUDE.md`.

## One method catalogue for every checkout surface

`app/pay/methods.ts` holds the method lists, the visibility rules
(`visibleMethods`), the Montonio fee (`montonioFee`) and the Stripe gross-up
maths. `/pay/[slug]` (invoice, POS and payment-link screens) and `/pay-preview`
(where the Gmail extension sends payers) all import from it. The preview kept
its own copy until 2026-09-11 and had drifted four ways at once: no filtering by
the merchant's toggles, no wallet row, no Stripe gross-up, and "Pay" on a rail
about to add a fee. **It is a real checkout, not a demo** - a payer arriving from
Gmail must see exactly what one arriving by link sees. Add a method or change a
fee there, and nowhere else.

**`/payment-success` decides what to say from the payment's status, never from
the URL.** Montonio sends a payer who cancelled at the bank to the same return
URL as one who paid, and the page used to greet both with "Payment successful -
Paid ✓" and a receipt. Three states: paid; still confirming (a bank notification
can trail the redirect by a few seconds, so it polls); and not paid once the polls
are spent, with a link back to the pay page carrying the reference only - the
charged total already contains the fee, so prefilling it would add the fee twice.

**The receipt itemises the fee, because the payer's accountant needs a line for
it.** A Montonio receipt (`/api/payment/receipt/[paymentId]`) returns
`payer_fee` and `invoice_amount` from `merchant_payments.payer_fee`, and both
the page and the PDF show "Invoice amount / Payment link fee / Total paid" with
the merchant (and their company code) as **Paid to**. The footer states that the
fee is a service charge received by the merchant and that HexaBee receives no
funds from the payer - which is the accounting truth on this rail: all of the
€60.49 lands with the merchant, who books the €0.49 as service income against
HexaBee's €0.39 and Montonio's €0.10 invoices. A merchant (Jumera, 2026-09-16)
asked how *their client* would account for the fee; until then the receipt
showed one total and nothing to book it against. Rows older than the column
have `payer_fee = null` and fall back to the single-amount layout; Stripe
sessions do too, since their gross-up is baked in and not recorded.

**`<html lang>` follows the payer's language toggle** (`PayLangProvider`). The
root layout hardcodes `en`, and Montonio's checkout reads its language from
that attribute, so every Lithuanian payer was handed an English bank page.

## Payer inbox - what a bare pay link shows

`/pay/<slug>` with nothing after it used to open an empty amount/reference
form, because a click carries no amount, no reference and no identity. Since
2026-09-16 it opens the **payer inbox** (`app/pay/PayerInbox.tsx`) whenever
the merchant has ever BCC'd an invoice (`uses_ledger` on `/api/pay/[slug]`):
the payer enters the address the invoice was sent to, a six-digit code
proves they can read it, and the page lists their unpaid invoices from
`merchant_invoices` - for this merchant first, then every other HexaBee
merchant that invoiced the same address. "Pay" is a link to
`/pay/<slug>?r=<number>`, the same screen a `?a=&r=` template link opens, so
nothing downstream changed. `/mano` is the same inbox with no merchant.

Why it exists: the merchant's accounting software decides whether `?a=&r=`
can go into an email at all (Rivilė needs a programmer, Centas cannot), and
the Gmail extension only helps payers who installed it. BCC plus a bare link
works from any program and any mail client on either side, which is the
product's whole claim. It is the first brick of a payer login - history,
receipts and financing offers belong on the list screen later.

Mechanics, and where each piece lives:

- `POST /api/pay/me/identify` checks the ledger holds *something* for the
  address before asking the backend to send a code. Saying "no invoices for
  this address" is deliberate - an invoice is no secret to its recipient, and
  it stops someone invoiced at a colleague's address waiting on an empty list.
- Codes are issued, hashed, rate-limited (3 per 10 min) and verified (5
  guesses, 10-minute life) in the **Python backend** (`app/payer_codes.py`,
  `POST /api/plugin/payer/{code,verify}`, table `payer_codes`), because that
  is where Resend already sends mail. This app only relays.
- A verified payer gets the `hb_payer` cookie (`lib/payer-auth.ts`, **12
  months** since 2026-10-07, raised from 30 days). Thirty days did not match
  what these invoices are: an association bills **once a year** and a school
  monthly, so nearly every payer would have re-requested a code before their
  next invoice - the exact friction the inbox exists to remove. The length is
  **one constant**, `SESSION_DAYS`, because the cookie `maxAge` and the JWT
  expiry both encode it and changing one alone signs the payer out silently
  while the browser still sends a cookie. It authorises no payment - the bank
  app authenticates every one - so SCA does not reach it; the trade is a shared
  device keeping a year of access to that payer's invoices, which is what the
  logout button is for.
  It is signed with `MERCHANT_JWT_SECRET` like the merchant session, so its
  token carries `kind: 'payer'` and `verifySession` in `merchant-auth.ts`
  refuses it - a payer token must never open the portal.
- `GET /api/pay/me?slug=` returns only rows with an invoice number: without
  one the pay page could not look the invoice up, so it could not be paid
  from here anyway.
- ⚠️ **It matches `payer_email_cc` as well as `payer_email`, and so does
  `/api/pay/me/identify` (2026-11-02).** The send path stores a second
  address on purpose - that is what the column is for - and HexaBee emails
  the invoice to both, so matching only the first told the second parent
  there was nothing for them about an invoice sitting in their own inbox.
  The two routes must stay in step: `identify` decides whether a code is
  sent at all, so an address the list would show but `identify` refuses
  leaves that payer unable to reach their invoice by any route.
  - Both degrade to the single-address query when the error names
    `payer_email_cc`, because here the column sits in a **WHERE clause** -
    a split deploy would otherwise throw into the catch and answer 503,
    taking the whole inbox down rather than costing one column. Same
    reasoning as `due_date` in `/api/merchant/invoices`.
  - **The BCC path now stores a second recipient too (2026-11-02).**
    `_ingest_email` used to take the first To/Cc that was not ours and discard
    the rest, so Kauno Valdorfo's director - who sent himself one invoice at
    two addresses - could pay from the work one and not the personal one.
    Gytis's call: a BCC'd invoice with several recipients is the same
    situation as one HexaBee sends to several addresses, and that path has
    always carried `payer_email_cc`. Two addresses only, in header order, and
    the second is capped at 320 characters because that column is
    `String(320)` while `payer_email` is unbounded - an over-long address is
    dropped rather than allowed to throw and cost the whole invoice.
  - ⚠️ **`payer_email` stays the first one.** Every reminder, SMS and
    `merchant_payers` lookup reads it, so the second address is a way IN to
    the inbox, never a second person to chase.
- The manual form is one click away in both directions (`showManual`); a
  merchant with no ledger rows never sees the inbox at all.
- **Settings offers the plain pay link as a QR** ("QR code for your invoices",
  2026-09-17): copy-as-image (`ClipboardItem` PNG - falls back to a download
  where the browser refuses) or download PNG, for the invoice template or the
  email body. A prospect's clients "are wary of clicking links"; a scan opens
  the very same page, inbox included. The POS QR (`?mode=pos`) is a different
  thing - it asks for an amount and is for counters, not invoices.
- **The referral ask lives on `/payment-success`, not on the checkout page**
  (2026-10-07). `loopPrefix` used to render under the payment buttons on
  `/pay/[slug]`, where it asked the payer to think about our business while
  they were trying to settle theirs - next to the single action that page
  exists for. It now appears **only when `isPaid`**, under the receipt, where
  the payer has just succeeded in about fifteen seconds and has something to
  recommend. The button uses the **Web Share API** - the payer is almost always
  on a phone, having just paid in their banking app, so the native share sheet
  is the shortest path to whoever they have in mind - and falls back to the
  clipboard on desktop. Neither failing shows an error: nothing on a receipt is
  worth an error. The old `loopPrefix`/`loopLink` strings were deleted rather
  than left unused, so nobody re-attaches the line to the checkout page because
  the string still exists.
- **The pay page no longer advertises the Gmail extension** (removed
  2026-09-16 with the `extHint*` strings and `hasExtension()`). The extension
  still works for anyone who has it - `?payload=` is still honoured - but the
  inbox replaced it as the answer to "the link carried nothing", so nothing
  points payers at the Web Store any more.

## POS v2 - the till enters the amount, the customer taps

`?mode=pos` used to redirect **the merchant's own device** to the checkout.
That works for a Stripe card on a tablet and not at all on the Montonio rail,
where the payer authenticates in their own banking app - handing the customer
the merchant's phone was never a checkout. Rebuilt 2026-09-23:

1. The till opens `/pay/<slug>?mode=pos`, enters the amount and presses
   **"Show to customer"** → `POST /api/pos/request` creates a `pos_requests`
   row and the screen turns into the waiting state (amount, QR, "waiting").
2. The customer taps a **static NFC sticker** or scans that QR → `/tap/<slug>`
   → `GET /api/pos/tap/<slug>` serves this merchant's newest live request →
   they see the amount (**never type it**) and pick a method.
3. `/api/payment/montonio` takes `pos_request_id`, claims the request and
   records `payment_id`. The fee is still decided in that route and nowhere
   else.
4. The Montonio webhook flips `pos_requests` to `paid`; the till polls
   `GET /api/pos/request?id=` every 2 s and shows **"Paid ✓"** with the amount
   that actually arrived - so a mismatch is visible at the counter instead of
   being found in the books.

**The sticker URL is static on purpose.** The amount lives in the request, not
in the tag, so one ~€1 NTAG sticker lasts forever and never has to be
re-programmed. Settings shows this link separately from the till QR: the till
QR opens the merchant's own screen, the sticker link is what the customer taps.

**No merchant session on `/api/pos/request`** - the till may be any device at
the counter, and the pay page it lives on has never required one. What bounds
the abuse: every route leads to money landing in *this merchant's* account;
exactly one request is live per merchant (a new one supersedes the last, which
is also why a corrected typo cannot be paid); requests die after ten minutes;
and the confirmation shows the paid amount. If tills ever become shared across
staff, a session is the next step, not a rewrite.

Works on the Stripe rail too (`/tap` grosses up with `grossUpAmountStr` when
the fee mode says payer), but it was built for Montonio, where it is the only
way a counter payment can work at all. Fits €50+ tickets - €0.49 on a €3 coffee
is 16 %.

## Tickets on a payment link (2026-12-10, production)

A fixed-price payment link on the **Montonio rail** can sell several at once
(`payment_links.allow_quantity`, `max_per_order`). The payer picks how many and
types their name; the receipt shows name, event and count and **is the ticket**;
the portal's "Dalyviai" page (`/merchant/payment-links/<short_id>`) is the
printable door list. Each ticket has its own QR (below); no seats.

- ⚠️ **`/api/payment/montonio` multiplies the link's OWN price**, re-read from
  cooperative-luck; the browser's amount is ignored. Since the same change a
  fixed-amount link is enforced server-side for every payment (before, the
  route trusted the browser's figure).
- **`max_uses` counts tickets**, so it is the seat limit: the webhook passes
  `merchant_payments.quantity` to `increment?count=`. `remaining` is checked at
  order creation, not at payment, so two buyers at once can oversell slightly.
- **One 0,49 EUR per payment, not per ticket** - Gytis, 2026-12-10.
- **Name, email and phone are all required** (Gytis, 2026-12-10), checked for
  shape in the route and the page. On the paid webhook the buyer is saved to
  `merchant_payers` like an invoiced customer, but with `from_payer`: a public
  form only fills blanks, skips an ambiguous name and never overwrites a
  contact the merchant typed. A buyer whose email is already on exactly one
  contact joins that contact (blank fields only), whatever name they typed.
- **Phone is international only** (`lib/buyer-contact.ts`, used by the page
  and the route): a country picker (+370 default), and a leading 0, or 8
  under +370, is refused rather than converted (Gytis). Common disposable
  mailbox domains are refused (hand-kept list). Never prefill these fields
  from the server by email - the page is public; the browser and
  `localStorage` (`hb_ticket_buyer`) prefill them instead.
- **Event date, venue and picture** live on `payment_links` (`event_starts_at`,
  `event_venue`, `event_image` BYTEA + `event_image_type`), set in the create
  form and editable on the attendee page. The browser shrinks the picture to a
  JPEG of at most 1600 px (`lib/event-image.ts`); the backend re-checks type by
  magic bytes and caps it at 2 MB, because it is served on a public URL
  (`/api/pay/payment-link/<short_id>/image`). `GET .../event` answers whatever
  the link's status, so a sold-out link's receipts still show when and where.
- **Ticket PDFs and the door check (2026-12-10, staging).** One
  `merchant_tickets` row per ticket, each with its own random 12-character
  code (`lib/tickets.ts`, created lazily by `ensureTickets` from the webhook or
  any viewer). `lib/ticket-pdf.ts` draws Gytis's two chosen designs: `phone`
  (B, one per page) and `print` (A, three to an A4), served by
  `/api/payment/tickets/<paymentId>?layout=`. The webhook emails the phone PDF
  after the response (`after()`, `lib/ticket-mail.ts` -> backend
  `POST /api/plugin/tickets/send`, which applies `REMINDER_ALLOWED_EMAILS`);
  the first ticket's `emailed_at` is claimed first so a redelivery cannot mail
  twice. The QR opens `/merchant/tickets/check/<code>`: needs the organiser's
  session, marks the ticket once, says "already used at HH:MM" after, has an
  undo. Signed-out scan -> login -> back to the check (`hb_return_to` cookie,
  only that path honoured). **The door scanner** is
  `/merchant/tickets/scan?link=<short_id>` ("Tikrinti bilietus" on the
  attendee page): camera stays on, BarcodeDetector where the browser has it
  and `jsqr` otherwise (iPhone Safari has none), a 4-second guard so the same
  QR held in view does not turn green into "already used", and a field for
  typing the code. With `link` the API refuses (and does not mark) a ticket
  for another event. ⚠️ Pass `'FAST'` to every `addImage`: uncompressed
  QR PNGs made a 4-ticket PDF 2.8 MB instead of 120 kB.
- ESTO is hidden on ticket links (its route does not multiply); Stripe merchants
  never see the option.
- **"Klausti, kas moka" (2026-12-11, Inga Motuzaitė).** `payment_links.ask_buyer`,
  per link and off by default, on any Montonio link that is not a ticket link
  (fixed or open amount): the payer gives a name or company name and an email,
  **no phone** (Gytis: nobody needed it). Asked for a gift voucher (must be sent
  somewhere) and donations (the donor is contacted later about the VMI
  declaration) - Montonio never returns the payer's name, so an open-amount
  payment was anonymous. `/api/payment/montonio` checks both and stores them on
  `merchant_payments` with `quantity` NULL, so no tickets are made or mailed;
  the receipt shows "Mokėtojas" and the link's list page shows them as
  "Mokėtojai". ESTO is hidden on such a link (its route records neither). Never
  ask for a personal code here: the merchant asks the donor by email if needed.
- `quantity` and `buyer_name` are written by a separate UPDATE in try/catch, so
  a split deploy costs the ticket details, never the payment.

## Deleting a payment link (2026-12-14, Inga Motuzaitė)

"Ištrinti" on the links page. `DELETE /api/admin/payment-links/[id]` removes
the row only when nobody ever tried to pay through it: `used_count` is 0
**and** `merchant_payments` holds no row with its `payment_link_short_id`
(an abandoned attempt moves no counter). Anything else is only disabled,
because payments, receipts and tickets name the link. If that read fails it
disables - the safe direction. The backend's `?hard=true` re-checks
`used_count` itself. Disabled links are hidden until "Rodyti išjungtas".

## Debt collection card (2026-12-11, production 2026-12-21)

`invoices/CollectionCard.tsx` + `/api/merchant/collection` (summary),
`/[action]` (prepare, send, send-sms, handed) and `/export?kind=handover|evidence`
(CSV). Backend: `hexabee-backend/app/collection.py`; read the parent
`CLAUDE.md` section first. The card renders only when the backend says
`enabled` (the merchant has `collection_partner`), because the warning names
the collector to the debtor. ⚠️ "Mark as handed over" sends back the warning
ids from the download's `X-Warning-Ids` header, never "everything ready now" -
a warning that ripened after the download was not in the file.

A handed-over invoice that is then paid (2026-12-21, staging) appears at the
top of the card with its reporting deadline and two answers, `/paid` with
`reported` or `collector`. The invoice row carries a "Handed to collection"
mark from `collection_handed_at`.
Before a partner is set, the same card shows the **offer** (`d.offer` from the
summary) to an LT merchant with overdue invoices: consent checkbox, then
`POST /api/merchant/collection/request`, which sends `consent` and the
session's email as the contact. The backend mails the collector once.

## Payment notices - one payment for several older invoices (2026-12-02)

`/n/<token>` (`app/n/[token]/NoticeScreen.tsx`, `/api/notice/[token]`) lists a
payer's unpaid invoices from earlier periods; they tick which to pay and pay
them in one Montonio payment. The backend builds and sends the notices
(`hexabee-backend/app/notices.py`); the Invoices page carries `NoticesCard`.

- ⚠️ **`/api/payment/montonio` takes the notice branch ONLY when
  `notice_token` is present.** The amount is the sum of the ticked rows still
  open (`lib/notice-charge.ts`, never the browser's figure), a ticked row no
  longer open refuses with 409, and the insert carries `covered_invoice_ids`.
  Every other payment runs the original code unchanged.
- The webhook closes `covered_invoice_ids` in its own statement and its own
  try, after the old reference match, so it cannot affect that path.
- Rows with `notice_id` are not "unsent" on the Invoices page and are left out
  of the send preview: they go out inside the notice.
- ⚠️ **Sending a notice stamps the NOTICE, never the invoice's own `sent_at`**
  (2026-12-02). So `/api/merchant/invoices` attaches `notice_sent_at`,
  `notice_sms_sent_at` and `notice_token` to each notice row, and the row
  says "Sent in a payment notice <date>" with a link to `/n/<token>` instead
  of the per-invoice reminder and SMS buttons - those would send the payer a
  second, separate letter about one invoice the notice already lists. Found
  by SB „Žaluma" on their first send day: the rows sat in "overdue" looking
  unsent while payers were paying the notice.
- `npm run verify:notice` pins the selection and the purpose; it fails when the
  stale-selection guard is removed.
- Each invoice shows what it was for (`describeInvoice`, the same rule as the
  backend letter's `describe()`) and, where a PDF is stored, a "View invoice"
  link served by `/api/notice/<token>/invoice/<id>` - only for an invoice that
  belongs to that notice, so a guessed id opens nothing.

## Invoice ledger

`merchant_invoices` is written by the Python backend from BCC'd invoices.
This app reads it (`/api/merchant/invoices`), triggers reminders
(`/api/merchant/invoices/[id]/remind` → internal-token proxy) and marks rows
paid from the Stripe webhook by matching the reference. **Wrap ledger queries in
try/catch** - the table may not exist yet in a fresh environment; degrade to an
empty list instead of a 500.

**Settling an invoice paid outside HexaBee (2026-09-30).** A bank transfer into
the merchant's own account never reaches us, so the row stayed `issued` and the
dunning loop kept chasing someone who had already paid. `POST
/api/merchant/invoices/[id]/paid` closes it (`DELETE` reopens), and the Invoices
table grew a "Settle" column for it. `/invoice-paid?t=<claim_token>` is the
payer's end of the same problem, reached from the reminder email.

- **Marking paid writes only `merchant_invoices`.** No `merchant_payments` row is
  created: this is money HexaBee never handled, and it must not reach the
  dashboard's takings or our monthly invoice to the merchant. `paid_source`
  (`hexabee` | `manual` | `centas` | NULL for older rows) keeps them apart, and
  both webhooks stamp `'hexabee'`. The export prints it as **Paid by**.
  - ⚠️ **Ask `lib/paid-source.ts`, never `paid_source === 'manual'`.** When
    the Centas reader added a third value on 2026-10-23, the accounting CSV
    and the Invoices page were both still a two-branch test, so every row
    closed from a merchant's own accounting reported as **"HexaBee"** - to
    their accountant, claiming a payment we never handled. `paidSourceKey`,
    `hexabeeProcessed` and `canReopen` hold that decision once; the CSV's
    labels are a complete `Record<PaidSource, string>`, so a fourth value
    fails the build rather than defaulting to "HexaBee".
  - **NULL reads as `hexabee` by reasoning, not as a fallback:** before the
    column existed, only a webhook could close an invoice.
- **`DELETE` refuses anything but `paid_source='manual'`** - a webhook-settled
  invoice records real money, and reopening it would restart the reminders.
- **A payer claim sets `payer_claimed_at`, never `status`.** It stops the
  automatic reminders (the backend filters on it) without asserting payment. The
  portal shows it as "Customer says paid" plus a banner, because it is the one
  row on that page that needs the merchant to go and look at their bank.
- **`POST /api/merchant/invoices/[id]/resume-reminders` undoes a false claim**,
  clearing it and resetting `reminders_sent` so the loop really can run again -
  clearing alone leaves a late claim permanently silencing the invoice. It keeps
  `last_reminder_at`, so nothing fires the same afternoon.
- **`GET /api/pay/invoice-paid` is read-only and `POST` performs the claim.**
  Mail clients prefetch links, so a mutating GET would claim invoices for payers
  who never clicked.
- **The Invoices page derives the outstanding total from the rows it is showing,
  never from the response.** `/api/merchant/invoices` used to compute it and the
  page held it in state, so the moment a merchant settled an invoice the yellow
  box still showed its amount and called it unpaid - the table had updated in
  place and the total had not. Any figure summarising rows that the page mutates
  locally has to be derived on render, or it will disagree with what is on
  screen. It also shows a zero rather than vanishing when the last invoice is
  settled, which is exactly when the merchant is looking for confirmation.
- **A disabled action must say what is missing, by name, as visible text.** The
  "Send reminder" button is dead for a row whose PDF gave no invoice number,
  amount or payer, and a generic tooltip left the merchant with nowhere to go -
  tooltips on a disabled button do not open on a touch screen at all. The row
  now prints "Missing: invoice number, amount" under the button.
- The three columns arrive by backend migration, so `/api/merchant/invoices`
  drops each one individually on a missing-column error (`OPTIONAL`) rather than
  falling through to the catch-all that answers "no invoices at all".

**The ledger is grouped by what a row needs doing to it (2026-10-16), and it
had to stop hiding rows first.** Baltijos licėjus asked for paid invoices to be
coloured light green so they could be skipped. The colour is there, but it was
the smaller half of the problem:

- ⚠️ **`/api/merchant/invoices` ran `LIMIT 200` with no pagination and nothing
  on screen saying so.** Kauno Valdorfo BCC'd 432 invoices in one day and saw
  200; worse, the outstanding total is derived from the rows, so **the yellow
  box under-reported the debt** by everything past the limit. Any sort or
  filter built on top would have inherited the lie - "12 unpaid" while 40 were
  unpaid and 28 were never fetched.
- The route now loads **every unpaid row with no limit** (that is the work, and
  it is bounded in practice because rows stop being unpaid) and the **newest
  300 paid ones**, plus a `paidSummary` counted in SQL. The summary is the one
  figure on this page that does not come from the rows, and it exists so the
  page can say "showing the newest 300 of 812" instead of quietly showing a
  slice. Everything else stays derived from the rows on screen - see the note
  above about the total that went stale when a merchant settled an invoice.
- Groups, in order: `unreadable` → `claimed` → `overdue` → `noRecipient` →
  `unsent`, then collapsed: `scheduled` → `paid` → `nothingToPay`. The order is
  what blocks what, not the date: an unreadable row can never be matched to a
  payment, and "not sent" is last because it is one batch button rather than N
  decisions.
- ⚠️ **`claimed` must never be folded into the paid group.** `payer_claimed_at`
  means the payer said they paid, so the reminders stopped - but nobody saw the
  money and `status` is still `issued`. It is the one row that needs the
  merchant to open their bank, so green would bury it and grouping it with the
  overdue rows makes it look like an ordinary debtor.
- ⚠️ **`unsent` asks `source`, never `sent_at` alone (fixed 2026-10-28).** A
  BCC row is emailed by the merchant from their own mail client, so nothing
  ever stamps `sent_at` on it - the `Invoice` type has said "NULL for every BCC
  row forever" since the column existed, and `groupOf` simply never asked. Every
  BCC invoice therefore sat in "not sent yet" permanently, and the backend's
  batch send filters `source = 'upload'`, so the single button offered against
  that group could not act on one row of it. At 432 BCC'd invoices in a day that
  is the whole "needs attention" list, unclearable. `awaitingSend()` now
  requires `source` to be `'upload'`; a NULL source (column unreadable) keeps
  the old test rather than guessing, because guessing `'bcc'` would silently
  empty the group of real work and guessing `'upload'` would restore the bug.
  Found by a merchant watching a demo, not by a type check - the types were
  right and the question asked of them was wrong.
- Headers and bands are ordinary `<tr>`s with `colSpan`, so the column widths,
  the hairlines and the table-to-cards mobile rule all keep working with no
  second layout. `groupOf` is the single place a row's group is decided.

**An invoice can be read perfectly and still owe nothing (2026-10-02).** A
merchant who applies the payer's prepayment on the invoice itself prints
`Mokėti: 0,00` under a total of 1043,40, or a negative when the payer overpaid.
`lib/invoice-amount.ts` holds the two predicates - `isPayable` and
`isSettledToNothing` - and every surface asks them rather than re-deriving:

- `/api/pay/[slug]/invoice-lookup` returns `nothing_to_pay`, and `/pay/[slug]`
  hides the payment methods and says so. The amount alone would have looked like
  an ordinary cheap invoice, and the payer would have been charged the flat fee
  on top of nothing.
- ⚠️ **A new drop must clear everything the last drop set (2026-10-06).**
  Dropping a settled invoice and then one this parser could not read left the
  previous reference in the field and its "nothing to pay" note on screen
  beside a live payment button - three answers from two invoices at once.
  Clearing inside each branch cannot fix that, because a branch knows what it
  is about to set and not what the last one did, so `handleInvoiceFile` clears
  the amount, reference, note, `nothingToPay` and both purposes **where the
  drop begins**. Add a field a drop can fill, and clear it there too.
- ⚠️ **`maxOutputTokens` was 2048 in `/api/invoice/parse` until 2026-10-06** -
  the exact ceiling that truncated `index.js` on 2026-10-05, raised there and
  never raised here, with a 6000-character text window against that file's
  15000. On VAL24535 (47 line items, 8591 characters of glyph-split text) the
  reply came back unparseable, the call fell through to the rules, which find
  nothing on such a PDF, and the response read every field `null` with
  `engine: "regex"`. **`engine` is the tell**: `regex` on an invoice the model
  should have read means the call failed, not that the document was poor. Now
  8192 and 15000, and VAL24535 reads 434.80 / VAL24535 / `1070 Jonas Darašas`.
  A lesson learned in one parser has to be carried to the other one the same
  day; these two are the pair this repo keeps getting wrong.
- ⚠️ **The dropped-PDF path did not ask the predicates, and "every surface"
  above was wrong until 2026-10-06.** `handleInvoiceFile` filled the amount on `Number(amount) > 0`,
  so a zero or a credit fell into the "could not find the amount" branch. Two
  consequences, the second serious: the amber "amount not found" line sat
  directly under the green "invoice read - details filled in below" box,
  contradicting it, and **`manualAmount` kept whatever the previous invoice had
  left in it**. Dropping NUOM-2691 (payable `0.00`) after VAL24654 therefore
  offered **Pay €317.76** to a payer who owed nothing. Found by dropping a real
  invoice on the production pay page, not by reading the code.
  - It now asks the same two predicates and reaches the same three states the
    ledger lookup does: settled to nothing (amount cleared, `nothingToPay`,
    note under the reference), payable (amount filled), or genuinely unreadable
    (amount **cleared**, error shown). Clearing in that last branch matters too
    - the message tells the payer to type the amount, so leaving the last
    invoice's number in the field invites them to pay it.
  - The green box says `dropDonePartial` when an error is showing, so it stops
    claiming fields were filled while the line below says they were not.
  - The `?a=` branch keeps its `> 0` test and is fine: it runs once on mount, so
    there is no earlier value to leave behind, and a link carrying `?r=` has the
    ledger lookup behind it. The hazard was stale state inside one session,
    which only the drop handler creates.
- `PayerInbox` still lists the invoice - it is the payer's statement, and a line
  that vanished would alarm more than it explains - but with no **Pay** button.
- The Invoices page keeps it out of `unpaidCount` and `awaitingPayerCount`,
  disables **Send reminder** and says why. It was already out of `outstanding`,
  which only ever summed amounts `> 0`.
- The status stays `issued`, never `paid`: nobody paid anything, and `paid`
  would put it in the dashboard's takings and in HexaBee's monthly invoice.

## Closing invoices from an uploaded bank statement (2026-11-12, staging)

"🏦 Upload bank statement" on the Invoices page (it replaced a bare link to
Settings). The merchant downloads camt.053/054 XML from their own bank and
drops it; `lib/bank-statement.ts` parses and matches,
`/api/merchant/invoices/statement` closes.

- ⚠️ **Why a file and not the bank's API:** reading an account through a bank
  API is PSD2 account information and needs a licence we do not hold. A file
  the merchant downloads is their own document. A licensed partner (Yapily /
  Enable Banking) would feed the same matcher later.
- ⚠️ **Positive evidence only**, the Centas/Rivilė rule: a line closes an
  invoice only when it names it (number, the digit code its purpose starts
  with, or the purpose text itself) AND pays the exact amount AND exactly one open invoice fits. Amount +
  payer name, part payments, several candidates and a second transfer for an
  invoice the same file just closed are suggestions, confirmed with the
  ordinary `/paid` route. `npm run verify:bank-statement` pins it and fails
  when either "amount optional" or "close on name" is reintroduced.
- `paid_source = 'statement'`, no `merchant_payments` row - money we never
  handled is never billed 0,39 EUR.
- `merchant_statement_entries` keeps only the lines that CLOSED something, so
  a re-upload closes nothing twice while ignored suggestions come back.
- ⚠️ **Checked against two real Artea (Šiaulių bankas) camt.053 files
  (2026-11-14):** both parse, every credit has a bank reference, date and
  text. But in November only 7 of 46 credits quoted the invoice number while
  33 quoted the purpose ("Už Rytį Černiauską") - which is why the purpose
  text counts as naming the invoice. A purpose names a child and repeats
  across months, so exact amount and a single candidate still decide.
- Debits and reversals (`RvslInd`) are skipped; a file that is not camt is
  refused (422), never read as an empty statement.

## The covering letter is written where the batch is sent (2026-11-12)

`invoices/LetterEditor.tsx` sits in the send card on the Invoices page; Settings
keeps only reply-to and the two PDF options. A school sends monthly and
extra-services invoices with different words, and editing Settings before each
batch was the complaint.

- ⚠️ **The editor must be reachable when nothing is waiting (2026-12-04).** The
  send card renders only while invoices are waiting, so between batches nobody
  could write or save a letter; a separate "Covering letter" card now carries
  the same `LetterEditor` whenever the send card is absent.
- What goes out is still `invoice_email_subject/body`. The editor writes it by
  itself after typing stops, and the send button waits (`onDirty`) until that
  lands - otherwise a batch could leave with the old wording on screen.
- Saved letters (`merchants.invoice_letter_templates`, JSONB, staff-editable,
  `/api/merchant/letter-templates`) are only a source to copy from; the sender
  never reads them, so deleting one cannot break a send.
- ⚠️ `PUT /api/merchant/invoice-template` writes **only the fields it is
  given**. Two screens now save halves of that row, and an unconditional write
  would let one erase the other.

## SMS to customers with no email (2026-10-15)

Some customers have no email address at all - in a garden association that is
why paper invoices still go out - and the payer inbox cannot serve them,
because it verifies by email. They get the same pay link by text, carrying
`?r=<invoice number>` so the pay page reads the amount and the payment purpose
from the ledger and nothing is typed.

This app holds the editor, the batch screen and the price; the Python backend
(`app/sms_sender.py`) does the sending. Settings has a card for the merchant's
own Tele2 credentials and message; the Invoices page shows a second batch card
beside the email one, and a **Remind by SMS** button on any row that has a
number.

- ⚠️ **`smsSegments` in `lib/sms-template.ts` is a second implementation of
  `segments()` in `sms_sender.py`**, and it has to be - the editor prices the
  message as the merchant types, which cannot be a request per keystroke. This
  is the exact kind of pairing this repo keeps getting wrong, so: `npm run
  verify:sms` pins 14 boundary cases and checks the default templates are
  byte-identical to the Python ones, `hexabee-backend/scripts/check_sms.py`
  pins the same cases there, and the editor asks
  `/api/merchant/sms/preview` once typing settles and **renders a red mismatch
  warning** if the two disagree. Run both after touching either file.
- ⚠️ **The price, not the character count, is what the card shows.** One
  Lithuanian letter moves the message from GSM-7 (160 characters a segment) to
  UCS-2 (70), so a polite Lithuanian sentence costs double. Nobody reads
  "UCS-2" and thinks about money; everybody reads a doubled euro figure. The
  defaults are diacritic-free as a starting point, and the merchant may
  overwrite them - Gytis's call: do not shorten the link, let them pay for the
  extra segments if they want the words.
- **The monthly allowance is printed above the button, every time.** Tele2 cap
  an account at 10 000 a month and have **no endpoint to query what is left**,
  so the figure comes from the backend counting its own rows. A number nobody
  looks at until it runs out is the Resend cliff with extra steps.
- **`{link}` is required** - `/api/merchant/sms-settings` refuses a template
  without it. A text telling someone they owe money with no way to pay it is
  worse than sending nothing: it costs the merchant and confuses the reader.
- **The token is write-only.** `GET` answers `hasToken`, never the value, and
  an absent `token` key means "leave it alone" while an empty string means
  "remove it" - otherwise a merchant saving their message text would silently
  lose their credentials. Owner-only, like the bank details; the message text
  is staff-editable, like the letter template.
- ⚠️ **The sender name must be the one Tele2 activated, and the field used to
  suggest otherwise (2026-10-19).** Its placeholder was the merchant's own
  `business_name`, which is the wrong answer: Tele2 accept only a sender name
  they have themselves purchased and activated, and refuse everything else
  with `Invalid sender name provided, verify that SenderName was acquired and
  still active`. SB „Žaluma" hit exactly that on a live call on 2026-10-16 -
  their own name failed and only the activated one worked. The placeholder is
  gone and `smsSenderNote` says the name must match character for character.
  A field that guesses an answer the merchant cannot verify on that screen is
  worse than an empty one. `smsTokenWhere` also says the key is one long line
  **inside** the file Tele2 send, not the file itself - which is the question
  that merchant actually asked.
- **`sms_sent_at` is independent of `sent_at`** and both are in `OPTIONAL` in
  `/api/merchant/invoices`. A customer with no address gets the text and never
  a letter, so one NULL must not read as "we have not contacted them".
- An invoice settling to nothing is **never** texted, though it is still
  emailed - see the predicates below.

## API keys expire, and the portal now says when (2026-10-23)

Both third-party keys on `settings/connections` stop working on a date, and
`expiryNote()` on that page renders both. **It prints the number of days, not
only the date** - `2026-11-22` asks the reader to do subtraction and nobody
does it - and turns red (`.hb-note-warn`) at 21 days, which is enough notice
to ask a bookkeeper for a new key before it is an emergency.

⚠️ **The two failures are not alike, and that is why one of them matters far
more.** An expired **Tele2** key fails a send loudly: the batch stops and says
so. An expired **Centas** key answers `{"success":0}`, which the reader treats
as "no documents", which cannot be told apart from "nobody owes anything" - so
nothing closes, no screen reports a fault, and reminders quietly resume
reaching people who have already paid. On the Centas card the date is the only
warning there will ever be.

- **Centas** (`centas_token_valid_until`) comes from Centas's own `/verify`,
  called by the backend **before the key is stored**. An unproven key is
  refused rather than saved, because once it is in the database a wrong key and
  an empty company look identical.
- **Tele2** (`tele2_token_valid_until`) is **decoded out of the key**, which is
  a JWT - `lib/jwt-exp.ts`, mirrored by `token_expiry()` in `sms_sender.py`
  because the admin panel writes this column too. Ten identical cases are
  pinned by `npm run verify:sms` and `scripts/check_sms.py`, beside the
  segment pair. Tele2 said on the telephone that their keys do not expire; SB
  „Žaluma"'s expires on 2027-01-31. ⚠️ `smsTokenWhere` had promised since
  2026-10-15 that "we will tell you before yours runs out" with **nothing
  behind it** - now true, and the sentence says what actually happens.
  - **The signature is never verified, and must not be.** Tele2 sign with a
    secret we do not hold; this reads a date off our own merchant's own
    credential to print it. A forged `exp` misleads only its forger.
  - ⚠️ An `exp` given in **milliseconds** is refused, not believed: it lands
    in the year 56000 and prints as a comfortable far-future date, the one
    answer worse than none. Both sides bound the year to 2020-2100.
  - It is written **only when the key is**: a new key brings its own date,
    clearing the key clears the date, and a save that does not touch the key
    must not touch the date. The portal re-fetches after storing a key,
    because the date is only knowable once the backend has decoded it - the
    one place a stale value here would actively mislead.
- Both key fields are **owner-only**, like the bank details.
- `/api/merchant/centas-settings` proxies both halves to
  `/api/plugin/merchant-centas`, because validation needs Centas and that is
  where `verify_token` lives. A backend 5xx is answered as "not connected" so
  this app can deploy first, exactly as `/api/merchant/sms-settings` degrades
  on a missing column.
- ⚠️ **The Centas card prints when the accounting was last read, and the
  Settings index carries a chip when it has gone stale.** This is the only
  failure on either page that reports nothing anywhere else: an expired token,
  an unreachable Centas and an empty company all answer `{"success":0}`, which
  the backend reads as "no documents", which is indistinguishable from "nobody
  owes anything". So invoices stop closing and the merchant's reminders go back
  to chasing customers who have already paid, with no error on any screen.
  - The healthy line is shown too ("last read ..."), because a warning nobody
    has ever seen in its normal state is a warning nobody trusts.
  - The **index chip appears only when something is wrong** - expired or stale.
    A fourth green badge there would bury the two that answer "can I be paid
    at all", which is what that screen is for.
  - The text says what it means for them, not that an error occurred: bank
    transfers will not close, and reminders may reach people who have paid.
- **The Centas card is gated to `business_country === 'LT'`, or to anyone who
  already has a key stored.** Centas is Lithuanian software; offering it to a
  UK merchant on Stripe is noise on the page where they look for the settings
  that decide whether they can take money. The second half of the condition
  stops a card from vanishing - and hiding a live integration - if someone
  changes their country.

**The invoice number is read by `lib/invoice-number.ts`, not by the route
(2026-10-28).** `detectInvoiceNumber` in the parent repo's `index.js` reads the
same field for the BCC ledger and the batch upload, so this is one rule written
twice - the pair this repo keeps getting wrong. `npm run verify:invoice-number`
pins **19 cases**, the same ones as `scripts/check_invoice_number.js` there, and
a case added on one side belongs on the other in the same change. Each case
runs in **both text shapes**, because `parsePdfBuffer` joins pdf2json's runs
with a space and this reader never sees a newline in production - anything
depending on a line break would pass a readable test file and fail on every
real invoice.

Two faults lived in the three regexes it replaced, and they were not the same
fault `index.js` had:

- ⚠️ **A number belonging to somebody else became the answer.** The last
  pattern was `(?:^|\s)([A-Z]{0,4}\d{4,10})(?=\s)` - any four-to-ten digit run
  anywhere on the page - so `Telefono nr. 86012345` returned `86012345` and
  `Customer No. 44120` returned `44120`. On this route that number becomes the
  reference the payer pays against; in the ledger it is the key a payment is
  matched on. It is the failure that once keyed a production row `1070`, a
  pupil's registration number, instead of `VAL24535`. `NOT_A_DOCUMENT_NUMBER`
  now excludes those labels by name and the loose digit-run pattern is **gone**
  rather than narrowed: an invoice printing its number with no label at all
  reads null, which is the honest answer. A plausible wrong key is worse than
  none - no key sends the page to the model, a wrong one is believed.
- **A label the invoice did not spell out in full was not read at all.** A bare
  `Nr. DEMO-2026-0147` under a `SĄSKAITA` heading, `Invoice: INV-2026-0088` and
  `Invoice Number INV/2026/0088` all came back null. Gemini goes first here, so
  the only symptom was a clean invoice reading nothing whenever the model was
  unavailable or `GEMINI_API_KEY` unset - and that fallback is load-bearing
  precisely then.
- ⚠️ **What the brief for this change said was wrong, and measuring came
  first.** It reported that no number containing a letter could be read, so
  both real merchants (`VAL#####`, `BL######`) were unreadable. They were not:
  the route had a third regex whose capture allowed letters, and those shapes
  passed before any of this. The dangerous half was the digit-grabbing, which
  the brief did not mention. **Run the check against the unfixed code before
  trusting a description of what is broken** - here it failed 10 of 38
  assertions, and not the ten that had been predicted.

Note what `/api/invoice/parse` does **not** do, so nobody reads this as fixed
too: `sendPdfToModel` asks whether the amount and IBAN came back, never the
number, while `index.js` keys that decision on `isPlausibleInvoiceNumber`. So a
readable invoice whose number this reader misses still never reaches the model
as an image here. Deliberately out of scope for 2026-10-28; it changes which
PDFs are sent to Gemini, which is a separate decision.

`isSettledToNothing` is deliberately **not** the negation of `isPayable` - a row
whose amount could not be read is also not payable, but that is a failure to
show the merchant, not a balance to report to the payer. Same split as
"could not be read" versus "no recipient yet".

**`due_date` (2026-09-29) is the column the reminder schedule runs on**, and the
Invoices table shows it with a "N days overdue" note. It is written by the
backend, so this app only displays it - but note what that catch-all would have
done on a split deploy: ship this app before the backend migration and the
`SELECT` fails on the missing column, the catch answers "no invoices", and the
merchant sees an empty ledger with no error anywhere. `/api/merchant/invoices`
therefore retries once with `NULL::date AS due_date` when the error mentions the
column, so a pending backend deploy costs that one column rather than the page.
Keep that shape when adding further columns to this query.

## Conventions

- Styling is inline `const s: Record<string, React.CSSProperties>` per page -
  match the surrounding page rather than introducing a CSS framework.
- Instant-save toggles (fee mode, reminders) follow one pattern: optimistic
  update → PUT `/api/merchant/profile` → revert and show a message on failure.
- Every `/api/merchant/*` route starts with `getSession()` and scopes queries by
  `merchant_id`. A route once shipped without it and let anyone mark any
  payment paid.
- DB access goes through `lib/db.ts` (`query`, `queryOne`) with parameterised
  SQL; auth through `lib/merchant-auth.ts`.
- Public API responses must not include Stripe account ids; return only fields
  the UI actually renders.

## The Stripe assumption

Stripe was the only rail for most of this codebase's life, so "has a Stripe
account" got written in wherever a readiness check was needed. Six places had to
be fixed on 2026-09-10 alone: the onboarding step order, the portal copy, the
onboarding completion guard, the settings Stripe card, the POS QR gate, the
payment-methods catalogue and the checkout preview. **Where you see
`stripe_account_id` used as a condition, the question is almost always about the
merchant's rail, not about Stripe.** Ask `isOnboardingComplete`, or branch on
`payment_rail` - and remember a Montonio merchant will never satisfy a Stripe
condition, so the failure is silent: they simply never see the thing.

## Onboarding completion

**"Has a Stripe account" is not the definition of a finished setup.** It was, in
six places - the `(portal)` layout and five pages - and a Montonio merchant never
has one, so every check bounced them back to onboarding from the screen that had
just told them they were done. `lib/onboarding.ts` holds the single predicate:
complete means the merchant can take a payment *on the rail they are on*, so
Stripe merchants need `stripe_account_id` and Montonio merchants need their store
keys. Use it rather than re-deriving; six copies of a rule are six chances to drift.

**The rail follows the country.** `payment_rail` is stored - the admin can set it
and the webhook reads it - but every profile save that carries a country
re-derives it in `/api/merchant/profile` (`MONTONIO_COUNTRIES` → `montonio`,
anything else → `stripe`). Until 2026-09-11 only the key-paste and the admin set
it, so a merchant who changed their country to the UK in Settings stayed on
Montonio and kept seeing methods no UK payer could use. **One exception:** a
Baltic merchant taking payments through Stripe with no Montonio store yet stays
on Stripe - that is the documented way to start while Montonio's KYC runs, and
flipping them would turn a working checkout into one with no buttons. GB always
switches: Montonio does not serve UK payers, so nothing works there until Stripe
is connected, and `isOnboardingComplete` sends them to connect it.

**`merchants.montonio_sandbox` - staging's way of onboarding without keys.**
`POST /api/merchant/montonio-sandbox` flags the row and `/api/payment/montonio`
then sends no keys, which the Node backend takes as its env sandbox store. The
endpoint refuses unless **`MONTONIO_SANDBOX_ONBOARDING=true`**, which is set on
staging only. A merchant with neither keys nor the flag is refused a payment
outright (409) - there is no silent fallback any more, because in production
that fallback would have been HexaBee holding a merchant's money.

**A Montonio merchant is put on `payer` when they first answer the country
question** (2026-09-24), because the column default is `'merchant'` and that now
means they absorb the whole €0.49 - the opposite of what every outreach letter
promises them. It happens in `/api/merchant/profile`, gated on
`onboarding_country_set` so it can only ever be the first answer; the merchant's
Settings toggle wins afterwards, and a `feeMode` in the same request wins over
both.

**Google sign-up no longer invents a business name** (2026-09-24). It used to
insert the person's Google display name into `business_name`, and every
payer-facing surface is built from that column - the payee on the pay page and
the receipt, the slug, the pay link, the QR, the BCC ledger address. The first
real merchant, a school, went live as a private individual's name on invoices to
parents. The column is now NULL until the merchant says what their business is
called, and both onboarding and Settings say in one line what the field is for.
`isOnboardingComplete` already required a name, so nothing downstream regressed;
everything that renders it already handled null. To repair a row that is already
wrong, use the admin's **Name / link** button (`PUT /api/admin/merchants/{id}/identity`)
rather than asking the merchant to correct it.

**Signing in with the wrong Google account creates a second merchant
(2026-12-17).** The callback creates a merchant for any address with no login,
so a live merchant who used a different Gmail landed in an empty account and
was asked to register again, with no way out: onboarding had no logout and the
login page bounced the session straight back. Google is now always asked to
show the account chooser (`prompt: 'select_account'`), and onboarding prints
the signed-in address with a sign-out link. Not fixed: the duplicate account
itself still gets created, and is cleaned up by the operator.

**"Atnaujinti" reopens a line with its own unit (2026-12-18).** Issued lines
store `unit` and `unit_price` beside the amount; the edit form had only the
amount and the quantity, so it guessed "vnt." and "val." was lost on every
correction. The stored rate is used only when it multiplies out to the stored
amount, so a hand-typed total still wins. Rows issued earlier carry neither.

**Baltic onboarding also asks for payments per month and a phone (2026-09-30)**,
both requested by Montonio's BD contact and both forwarded with the partner
announcement in `notifyPartnerIfBaltic`. They are required in the form, written
with `COALESCE` like every other profile field so a Settings save cannot wipe
them, and deliberately **not** part of `isOnboardingComplete` - the two merchants
who registered before they existed would otherwise be thrown back into
onboarding. The announcement passes them only when present; being announced
matters more than being announced completely.

**IBAN is required off the UK**, at onboarding and in Settings, normalised to
no spaces and upper case. It is where a manual payer sends money and how
`/pay-preview` (the Gmail extension) finds the merchant on an invoice -
`WHERE iban = $1`, so a stored IBAN with spaces was never found. GB merchants
give a sort code and account number instead.

**Bank details are written only when the request carries them.** The fee-mode
and reminder toggles PUT one field each to `/api/merchant/profile`; that route
used to write `iban = $2` unconditionally, so every toggle erased the IBAN and
sort code. `touchesBank` gates the three columns now.

## Assets and country coverage

- **`public/hexabee-logo.svg` is mostly empty space.** The artwork occupies
  1037x352 inside a 1500x1000 viewBox, so a rendered height of 160px draws a mark
  about 56px tall. Raising the height adds padding, not logo - which is why it
  "would not get bigger". `hexabee-logo-tight.svg` is the same file cropped to the
  content, used where the mark should fill its box. Do not crop the original: it
  is used in roughly sixteen places, including the portal chrome and the PDF
  receipt template, all sized against that padding.
- **The country dropdowns list only where a payment can actually complete**: GB on
  Stripe, and LT/LV/EE/FI/PL on Montonio. The list used to run to 30 countries, so
  a merchant could pick Germany, finish onboarding and land on a checkout with no
  working method - the failure arriving long after the choice that caused it. Both
  lists (`onboarding/page.tsx`, `settings/page.tsx`) keep a saved country that is
  no longer offered selectable, or the select would fall back to its first option
  and silently move that merchant to the UK on their next save.

## Environment variables

`MERCHANT_JWT_SECRET` (**mandatory - no fallback, app must fail to boot**),
`DATABASE_URL`, `BACKEND_URL` (Node payments backend), `ADMIN_API_BASE_URL`
(FastAPI), `INTERNAL_SERVICE_TOKEN`, `BACKEND_API_TOKEN`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`,
`NEXT_PUBLIC_STRIPE_ENV`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID/SECRET`,
`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_CHECKOUT_URL`, `NEXT_PUBLIC_INBOUND_DOMAIN`.

Montonio rail: `MONTONIO_SECRET_KEY`, `MONTONIO_ACCESS_KEY` (webhook only - the
Node backend holds its own copies for creating orders). `MONTONIO_SANDBOX_ONBOARDING=true`
**on staging only** - it lets any merchant run on HexaBee's sandbox store; in
production it would let a merchant settle into our account.

`NEXT_PUBLIC_*` values are baked in at build time - after changing one, redeploy
(a staging branch build will not pick up a variable added after it was built).
**Server-side variables need a redeploy too.** A deployment carries the env it
was created with, so adding a variable in the Vercel dashboard does nothing for
deployments already running. This cost an afternoon on the Montonio webhook: it
returned 500 `Not configured` on every delivery while the key sat in the
dashboard, and only a fresh build picked it up. Push an empty commit if there is
nothing else to ship.

## Montonio webhook

`/api/payments/webhooks/montonio` - **the token arrives as a query parameter,
`?order-token=<jwt>`, with an empty POST body**, not as `{ orderToken }` in JSON
the way Montonio's docs example shows. Verified against real sandbox deliveries
(User-Agent `MontonioWebhooks/1.0`). Read both sources and never let body parsing
throw. The JWT signature is the only authentication - there is no shared header -
so verification plus an `accessKey` check is mandatory.

`merchantReference` is `merchant_payments.id`, generated in `/api/payment/montonio`
*before* the order is created, because Montonio requires it unique per store and
an invoice number repeats across retries. It is matched on the primary key, which
is a `uuid` column: a reference of any other shape throws in Postgres, so the
handler shape-checks it and acknowledges anything that is not ours. A 500 here is
never harmless - Montonio retries the same token until it expires.

`senderIban` and `senderName` come back **null** on real bank payments. They are
not a reconciliation fallback; the reference is all there is.

**The webhook counts payment-link uses**, because nothing else can: Stripe passes
the link's short id through session metadata, but Montonio's token carries only
its own fields, so `/api/payment/montonio` stores it on
`merchant_payments.payment_link_short_id` and the webhook posts to
`/api/plugin/payment-links/{short_id}/increment`. It fires only on the delivery
that actually flips the row (`UPDATE … WHERE status <> 'paid'`) - Montonio
redelivers the same token until it expires, and a counter that moved once per
delivery would read four uses for one payment. Failing to count never fails the
webhook: a settled payment must not turn into a retry loop over a counter.

## Debugging a staging 500 - read the logs first

Vercel runtime logs name the cause in one line; deploy dashboards do not. POS v2
cost half an hour to a wrong guess ("the backend migration has not landed") when
the log said `column "currency" does not exist` all along - Railway had deployed
fine. Pull them before theorising about deploys:

`get_runtime_logs` scoped to a `deploymentId` (an unscoped query over a wide
window times out on this plan), or the deployment's **Logs** tab.

**`merchants` has no `currency` column - it is `business_currency`.** Only the
`/api/pay/[slug]` *response* renames it, so copying the response shape into a new
query fails at runtime and never at build time. The same trap exists for any
field that route reshapes.

## Verifying changes

`MERCHANT_JWT_SECRET=x npx tsc --noEmit` and `MERCHANT_JWT_SECRET=x npm run build`.
There are no automated tests: exercise the real flow on staging - pay page in a
browser, Stripe test card `4242 4242 4242 4242`, then check the merchant
dashboard and the invoice status.

`npm run verify:receipt-font` is the one exception - a real check, because the
thing it guards cannot be caught any other way (see the receipt section above).
Run it after touching **`lib/pdf-font.ts`** - the subset moved there on
2026-10-29 when the issued invoice became its second caller. It was written
against a deliberately broken font, so it is known to fail when it should.

**Three more checks arrived with invoice issuing (2026-10-29)**, and they guard
the same kind of thing - a rule that cannot be caught by a type check:

- `npm run verify:invoice-pdf` pins the arithmetic of the issued document and
  renders a real PDF, asserting the embedded font registered. That failure is
  otherwise silent: jsPDF swallows a bad name table and every Lithuanian name
  is folded to ASCII.
- ⚠️ **The same check records every text drawn and refuses two that overlap
  (2026-12-17).** The quantity is right-aligned and grows leftwards, and the
  description column left it a fixed 6mm, so "5,00 val." was printed over a
  long service name (VšĮ Aukim!). The description now stops before the widest
  quantity on that invoice. Stored PDFs keep the old drawing until the invoice
  is saved again through "Atnaujinti".
- `npm run verify:payment-reference` pins what may go into Montonio's
  **structured** reference field - the one field in that payload a bank can
  refuse the payment over. 23 cases from real invoices; it fails **12** of them
  against the naive "send the purpose's first token" rule, including
  `AA-017A Raimondas Gabrilavičius` and three purposes that would have sent the
  word `Už` to a bank as a reference number.
- ⚠️ **The importer can fill `payer_email_cc` (2026-11-02).** The ledger row
  has carried a second address since the send path was built, HexaBee emails
  the invoice to **both**, and the Invoices page lets a merchant type one in -
  the importer was the only place that could not, so a sheet already holding
  both addresses meant retyping the second one 46 times. The **second** email
  column becomes the cc: position decides it, because no sheet labels them
  first and second, and an explicit word (antras, papildomas, second, cc) wins
  over position. ⚠️ The same address in both columns is **one** recipient and
  the cc is dropped - the send path de-duplicates for the same reason, and
  posting one invoice to one mailbox twice spends a message out of Resend's
  daily cap and reads as a fault.
- ⚠️ **Renaming the sheet is the one remaining way to give EVERY customer a
  second invoice (2026-11-03).** `issue_key` is the sheet name plus the person,
  so calling the tab "2026m. rugsėjo mėn. (taisyta)" - exactly what somebody
  does while correcting a file - changes all 46 keys at once and re-issues the
  lot under fresh numbers. `similarBatches` names the earlier label and says
  what would happen; it **warns and never blocks**, because a merchant
  legitimately runs two sheets in a month. ⚠️ "Same batch" is decided on the
  RAW label, not the normalised one: "rugsėjo mėn" and "rugsėjo mėn." key
  differently, so that missing full stop alone re-issues everything - a case
  the check caught and reading the code twice did not.
- `npm run verify:detect-layout` pins `detectLayout` - where the headings are
  and where the data starts, found instead of asked. ⚠️ This file used to say
  the header row "cannot be guessed", which was decided **without trying**, and
  it became the two form fields a merchant is asked first and cannot answer.
  Seven shapes, including the one that makes counting text cells wrong: data
  rows of names are text too, so what identifies a header is text standing
  **over columns that hold numbers**. On the merchant's real September sheet it
  returns row 5 and row 7 with no input at all.
- `npm run verify:invoice-import` runs `scripts/fixtures/invoice-import.xlsx`
  through the reader and the mapping. Every row of that fixture is a shape
  found in a merchant's real sheet - a hand override, float noise, a formula
  with no cached value, a price list below the data.
- ⚠️ **A currency word in a heading is a unit, never a role (2026-12-10).**
  Baltijos licėjus appended " EUR" to every heading and the month could not
  be issued: "Komentarai EUR" fell through to the `eur` money rule and became
  a charge (10 rows refused), and every line read "Pietūs EUR". The mapping is
  re-detected from the headings on every upload, so a renamed heading changes
  the role whatever was saved. `stripCurrency` takes the word off before any
  rule reads it; a bare currency still counts as money only past
  `NOT_A_CHARGE` (balances, receipts, comments). Their real October file with
  " EUR" appended now gives the same 47 invoices as without, and
  `verify:invoice-import` pins four suffix shapes - six of its cases failed
  on the old code.
- ⚠️ **The letterhead card is no longer owner-only (2026-11-03), and the field
  list is the thing that can now fail silently.** It was owner-only on the
  reasoning that a payee on an accounting document is the same class of
  decision as the bank details - true-sounding, and at both schools the
  director owns the account while the administrator or the bookkeeper does the
  invoicing, so the school's own address could only be typed by whoever never
  signs in. Gytis's call: invoice details, staff enter them. What stayed
  owner-only is where it matters - `business_name` and the bank account on
  `/api/merchant/profile`, so a phished staff password still cannot redirect a
  payout. `lib/issue-fields.ts` holds the list, because
  `/api/merchant/invoices/issue-settings` copies on **only the keys it knows**:
  a field added to the form and not to that list is dropped while the save
  reports success, which no type check can see (the body is built by hand and
  `res.json()` is `any` at both ends). `npm run verify:issue-fields` reads the
  form itself and pins it, plus that no `isStaff` or `owner_only` has grown
  back on either the card or the route. It was proven against three
  reintroduced faults, and its first run failed on a **comment** of its own
  that merely named `isStaff` - so it strips comments before looking.
- **An order list can be issued: quantities and one total, no amounts
  (2026-12-18).** Role `line_quantity` charges `quantity x unitPrice`; a school
  sent one column per sock size with the prices only inside the total's formula,
  and every row was refused. `suggestMapping` chooses it only when the sheet has
  a total, quantity columns and NO amount, discount or balance column, and
  `deriveUnitPrices` solves the prices from the rows (a single-item row gives a
  price, the most common answer wins, a tie gives none).
  - ⚠️ The merchant's own total still refuses every row the multiplication does
    not reach. A price that cannot be solved is asked for (`no_price`).
  - ⚠️ `withSavedRefinements` carries nothing onto such a column: last order's
    price must not be charged on this order's item.
  - ⚠️ An order list's tab needs a new name per order. `issue_key` is the tab
    name plus the person, so a second order on a tab with the same name reads
    as already issued.
- ⚠️ **The issued invoice printed no quantity and no unit price at all, on
  every document, until 2026-11-03** - found by Gytis on a real invoice, not by
  any check here. The heading rule recognised a quantity column and marked it
  `ignore`, which made it indistinguishable from "Klasė" or "Komentarai", so
  nothing could attach it to a line: `qty` was always null, and
  `unitPricePrintable` therefore refused the rate as well. `qtyFrom` was only
  ever set **by hand**.
  - `role: 'quantity'` now names such a column, and `matchQuantity` decides
    **per row** which one belongs to a line, by testing that
    `qty × unitPrice` equals the amount already read off the sheet. It
    verifies; it never chooses. That is required rather than tidy: column F is
    "Pietūs ir pavakariai vnt" and G is "Tik pietūs vnt.", so the count behind
    the lunch charge depends on the pupil, and the `qtyFrom: 'F'` that was
    pinned in `BALTIJOS_LICEJUS_MAPPING` would print a wrong count for every
    lunch-only child.
  - ⚠️ **`quantityPrintable` gates the quantity too, not only the rate.** They
    are two halves of one statement: printing "21 vnt." beside 54,60 with the
    rate suppressed invites the reader to divide and read 2,60 a lunch, a price
    the school never charged. That is the hand override of rule 1 and it is in
    the real data. A quantity with **no** rate beside it still prints - it
    asserts nothing checkable.
  - `unitPricePrintable` now compares on the **absolute** amount, so a discount
    line prints like any other; their own invoice does. Nothing regressed,
    because `qty` was never populated before the same day.
  - ⚠️ **A quantity column is excluded from the `unreadable_cell` refusal.** It
    is documentation, and an optional field must never refuse a row whose
    amount is perfectly readable.
  - ⚠️ **The preview was showing a rate the document refuses to print**, and
    had been since issuing shipped: it rendered `unitPrice` whenever it was
    set, with no rule-2 gate. It now imports the same two predicates. A preview
    the merchant proofreads must be what the document says.
  - ⚠️ **The row-7 assertions in `verify:invoice-import` passed on the broken
    code**, because `BALTIJOS_LICEJUS_MAPPING` has `qtyFrom` wired in by hand -
    so the exemplar printed a quantity while every merchant using the
    suggester got none. The check now also builds from the **suggested**
    mapping, which is what a merchant actually has; mutating that one line back
    to `ignore` fails six of its assertions.
- ⚠️ **An invoice could not carry a balance brought forward, so a parent who
  had paid ahead was billed the full amount (built 2026-11-03).** The document
  always supported it - `computePayable` is `lines + openingBalance` and the
  Lithuanian label is already `Pradinis įsiskolinimas` - but nothing could
  supply the figure: every caller passed `null`, so the block was omitted from
  every invoice ever issued. Baltijos licėjus' own BL2610001 reads 530,00 +
  (-2 650,00) = **-2 120,00**, and reproducing it with our generator matched to
  the cent.
  - `role: 'opening_balance'` reads one column. ⚠️ **The sign is the
    merchant's, taken as printed, never derived**: on their sheet a credit is a
    POSITIVE "Įplaukos už mokslą" while the invoice prints it negative, and
    there are **four** separate receipt columns whose combination rule is
    theirs. So they state one column with the invoice's own sign.
  - ⚠️ **It never enters `linesTotal`** - it is not something charged - **and
    the totals check now compares against the PAYABLE**, `lines + balance`.
    Comparing against the lines alone refuses every invoice carrying a balance,
    which two separate mutations of the check confirm.
  - ⚠️ **"Likutis pabaigai" is the CLOSING balance** - minus the payable - and
    sits right beside the opening one. It is excluded from the money sniffer
    along with `permok` and `įsiskolin`, because a balance read as a charge is
    the measured 5 830,00 failure. The `pabaig` guard looked tested and was
    not: the fixture heading carries no "pradin" or "permok", so mutating the
    guard away broke nothing. "Permoka pabaigai" is the shape that needs it,
    and is now a case.
  - ⚠️ `pradin\S*`, not `pradin\w*` - `\w` is ASCII-only, so "Pradinė skola"
    failed at the `ė`. The same trap that made `detectInvoiceNumber` return
    "FAKT" out of "SĄSKAITA FAKTŪRA".
  - On a merged invoice the known balances **add**, and all-unknown stays
    unknown: one child with a credit and another without is a parent with that
    credit, and they pay as one.
  - `verify:invoice-import` now also pins **role parity** - every role the lib
    can produce must be in the issue page's union, its `ROLES` list and both
    dictionaries, because a missing one renders as "not used" and is written
    back on the next save.
- ⚠️ **The two buttons on the issue screen were one pass, so "reissue the 1
  corrected invoice" sent the whole remaining batch (fixed 2026-11-03).**
  `pending` answered `true` for any key it had not seen **whatever the flag
  said**, so the correction went out together with every row that had never
  been issued - to real parents, from a button whose label said 1. The screen
  had always treated them as separate: each button states its own count and
  takes its progress total from a different field (`changed` against
  `toIssue`). `selectsForIssue` in `lib/invoice-issue.ts` now **selects**
  rather than permits, and `npm run verify:invoice-issue` pins the property
  that matters - **disjointness**: for every ledger state at most one press may
  claim a row, so no press can send a family their first invoice and a
  correction of it. Restoring the one line fails both the direct case and the
  disjointness check.
- ⚠️ **The light grey rule between invoice lines struck through the text**
  (removed 2026-11-03). It was drawn at `y - 0.6` *after* `y` had advanced,
  which is 0.6mm **above the next row's baseline** - so it ran through the
  lower third of that row's letters rather than between the rows. At 9.5pt on a
  4.6mm line there is no room for a rule between one baseline and the next.
  Gytis's call: the table reads correctly without it, so nothing replaced it.
- ⚠️ **A role the lib can produce and the issue page's own union omits is
  silently demoted.** `<select value={role}>` matches no `<option>`, so the
  browser shows the **first** one - "not used" - and saving the mapping writes
  that back. `payer_email_cc` sat in exactly that state from 2026-11-02 to
  2026-11-03: the second parent's address was detected, displayed as "not
  used", and lost on the next save. Keep `ColumnRole`, `ROLES` and both
  `t.issue.roles` dictionaries in step with `lib/invoice-import.ts`.
- `npm run verify:invoice-source` pairs with
  `hexabee-backend/scripts/check_invoice_source.py`: what may be emailed is one
  rule written twice, and the portal must not offer a send the backend refuses.

`npm run verify:invoice-number` was proven to fail before
it was trusted: run against the three regexes it replaced it failed **10 of 38
assertions**, including two where a telephone number and a customer number came
back as the invoice number. Pair it with `npm run verify:invoice-number` in the
parent repo - same 19 cases, two readers.

`npm run verify:sms` compiles `lib/sms-template.ts` and
checks the segment boundaries and the default templates against the Python
sender's, because that pair is one rule written twice and a disagreement shows
a merchant one price while they are charged another. Pair it with
`cd ../hexabee-backend && python3 scripts/check_sms.py`.

⚠️ `npm run lint` has three pre-existing errors unrelated to any of this -
unused `return_url` in `/api/payment/montonio` and unused `MONTONIO_METHODS` /
`montonioVisible` imports in `app/pay/[slug]/page.tsx`. They predate
2026-10-15 and are noted here so a red lint is not mistaken for something a
new change broke. Clear them when next in those files.

## The question on the receipt page (2026-12-29)

After a paid non-Stripe payment `/payment-success` asks whether the payer issues
invoices too (`PayerLead.tsx`, wording in `lib/mask-email.ts`, stored with the
request). ⚠️ The page is public: `/api/payment/receipt` returns only a **masked**
address and `/api/payment/lead` reads the full one again server-side. Never
return the full address. `npm run verify:mask-email`.
