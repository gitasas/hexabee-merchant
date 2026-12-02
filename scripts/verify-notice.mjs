/**
 * What a payment notice charges and what the bank is told.
 *
 *   npm run verify:notice
 *
 * A notice pays several older invoices in ONE payment. Two things decide
 * money and the bookkeeper's reconciliation, so they are pinned:
 *
 * - `selectFromNotice` - the amount is the sum of the ticked rows STILL OPEN.
 *   A ticked id that is not open refuses the payment (the payer reloads),
 *   rather than charging for an invoice that was paid meanwhile.
 * - `noticePurpose` - `<numbers> <code> <name>`, the order of a single Rivilė
 *   invoice's purpose. The code and name survive the 140-character cut,
 *   because Brigita reconciles by "Z2163" or "Darius Oliškevičius".
 *
 * Exit codes: 0 all agree, 1 a case disagrees, 2 the check could not run.
 */
import { compileLib } from './compile-lib.mjs';

let lib, mod;
try {
  lib = compileLib(['lib/notice-charge.ts'], '.verify-notice');
  mod = await lib.load('notice-charge.js');
} catch (err) {
  console.error('could not compile lib/notice-charge.ts:', err.message);
  process.exit(2);
}

let failures = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failures++; console.log(`FAIL  ${label}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`); }
  else console.log(`ok    ${label}`);
};

const open = [
  { id: 'A', invoice_number: 'Ž240512', amount: '60.00', currency: 'EUR' },
  { id: 'B', invoice_number: 'Ž250733', amount: '45.10', currency: 'EUR' },
  { id: 'C', invoice_number: 'Ž250734', amount: '0.20', currency: 'EUR' },
];

eq('all ticked: the sum, oldest first',
  mod.selectFromNotice(open, ['C', 'A', 'B']),
  { ok: true, ids: ['A', 'B', 'C'], numbers: ['Ž240512', 'Ž250733', 'Ž250734'], amountCents: 10530, currency: 'EUR' });
eq('some ticked',
  mod.selectFromNotice(open, ['B']),
  { ok: true, ids: ['B'], numbers: ['Ž250733'], amountCents: 4510, currency: 'EUR' });
eq('a duplicate counts once', mod.selectFromNotice(open, ['A', 'A']).amountCents, 6000);
eq('ids compare case-insensitively (uuid)', mod.selectFromNotice([{ ...open[0], id: 'ab' }], ['AB']).ok, true);
eq('float noise does not move a cent', mod.selectFromNotice(
  [{ id: 'x', invoice_number: '1', amount: 0.1, currency: 'EUR' }, { id: 'y', invoice_number: '2', amount: 0.2, currency: 'EUR' }],
  ['x', 'y']).amountCents, 30);
eq('nothing ticked is refused', mod.selectFromNotice(open, []), { ok: false, error: 'empty' });
eq('not an array is refused', mod.selectFromNotice(open, 'A'), { ok: false, error: 'empty' });
// ⚠️ The case that protects the payer: an invoice paid since the page loaded.
eq('a ticked invoice no longer open refuses the WHOLE payment', mod.selectFromNotice(open, ['A', 'Z']), { ok: false, error: 'stale' });
eq('a non-string id is refused', mod.selectFromNotice(open, ['A', 7]), { ok: false, error: 'stale' });
eq('mixed currencies are refused', mod.selectFromNotice(
  [open[0], { ...open[1], currency: 'GBP' }], ['A', 'B']), { ok: false, error: 'currency' });

eq('purpose: numbers, code, name',
  mod.noticePurpose(['Ž240512', 'Ž250733'], 'Z2163', 'Darius Oliškevičius'),
  'Ž240512, Ž250733 Z2163 Darius Oliškevičius');
eq('purpose: one invoice reads like a single invoice',
  mod.noticePurpose(['Ž260359'], 'Z2193', 'Ieva Kaminskienė'), 'Ž260359 Z2193 Ieva Kaminskienė');
const many = Array.from({ length: 30 }, (_, i) => `Ž25${String(1000 + i)}`);
const long = mod.noticePurpose(many, 'Z2163', 'Darius Oliškevičius');
eq('purpose: never over 140', long.length <= 140, true);
eq('purpose: code and name survive the cut', long.endsWith(' Z2163 Darius Oliškevičius'), true);
eq('purpose: numbers dropped whole, never cut mid-number',
  long.replace(' Z2163 Darius Oliškevičius', '').split(', ').every(n => many.includes(n)), true);
eq('purpose: no name still carries the code', mod.noticePurpose(['Ž1'], 'Z1', null), 'Ž1 Z1');

// The same case as check_notices.py, so the page and the letter name an
// invoice identically.
eq('description: each line once, in order', mod.describeInvoice([
  { description: 'Metinis Bendrijos mokestis', amount: '60' },
  { description: 'Mokestis už 2024m. 01-12 mėn.', amount: null },
  { description: 'Metinis Bendrijos mokestis', amount: '5' },
]), 'Metinis Bendrijos mokestis, Mokestis už 2024m. 01-12 mėn.');
eq('description: no lines, nothing', mod.describeInvoice(null), '');

lib.cleanup();
if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nall ok');
