#!/usr/bin/env node
/** Rules for connecting an AI assistant: npm run verify:ai. Exit 0 pass, 1 fail. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { compileLib } from './compile-lib.mjs';

let failures = 0, n = 0;
const eq = (label, got, want) => { n += 1; if (got !== want) { failures += 1; console.error(`FAIL  ${label}: got ${got}, want ${want}`); } };
const c = compileLib(['lib/ai-oauth.ts', 'lib/return-to.ts', 'lib/ai-lines.ts', 'lib/ai-letter.ts', 'lib/invoice-manual.ts', 'lib/invoice-issue.ts', 'lib/ai-invoice-input.ts'], '.verify-ai');
try {
  const o = await c.load('ai-oauth.js');
  const { safeReturnTo } = await c.load('return-to.js');
  const v = 'a'.repeat(43), ch = createHash('sha256').update(v).digest('base64url');
  eq('pkce right', o.pkceMatches(v, ch), true);
  eq('pkce wrong', o.pkceMatches('b'.repeat(43), ch), false);
  eq('pkce plain', o.pkceMatches(v, v), false);
  eq('pkce empty', o.pkceMatches('', ch), false);
  for (const [u, want] of [
    ['https://claude.ai/api/mcp/auth_callback', true], ['http://localhost:1234/cb', true], ['http://127.0.0.1/cb', true],
    ['http://evil.com/cb', false], ['javascript:alert(1)', false], ['https://a@evil.com/', false],
    ['https://a.com/#x', false], ['claude://cb', false], [5, false],
  ]) eq(`redirect ${u}`, o.redirectAllowed(u), want);
  const reg = ['https://claude.ai/cb', 'http://localhost:1/cb'];
  eq('exact', o.redirectMatches(reg, 'https://claude.ai/cb'), true);
  eq('other path', o.redirectMatches(reg, 'https://claude.ai/cb2'), false);
  eq('loopback port', o.redirectMatches(reg, 'http://localhost:999/cb'), true);
  eq('loopback path', o.redirectMatches(reg, 'http://localhost:999/x'), false);
  // The name comes from the address, and look-alike addresses get none.
  eq('claude', o.knownAssistant('https://claude.ai/cb'), 'Claude');
  for (const u of ['https://claude.ai.evil.com/cb', 'https://evilclaude.ai/cb', 'http://claude.ai/cb', 'https://evil.com/claude.ai']) eq(`fake ${u}`, o.knownAssistant(u), null);
  const me = 'https://m.example';
  eq('resource', o.resourceOk(`${me}/mcp`, me), true);
  eq('resource slash', o.resourceOk(`${me}/`, me), true);
  eq('other resource', o.resourceOk('https://other.example/mcp', me), false);
  const id = '0b6f0c2e-6a55-4d3e-9d0c-111111111111';
  eq('return connect', safeReturnTo(`/merchant/connect-ai/${id}`), `/merchant/connect-ai/${id}`);
  eq('return draft', safeReturnTo(`/merchant/ai/${id}`), `/merchant/ai/${id}`);
  eq('return list', safeReturnTo(`/merchant/ai/list/${id}`), `/merchant/ai/list/${id}`);
  eq('return ticket', safeReturnTo('/merchant/tickets/check/ABCD1234'), '/merchant/tickets/check/ABCD1234');
  for (const u of ['//evil.com', 'https://evil.com', '/merchant/settings', `/merchant/ai/${id}/../x`]) eq(`return ${u}`, safeReturnTo(u), null);
  const { completeLines } = await c.load('ai-lines.js');
  const L = l => { const r = completeLines([{ description: 'x', ...l }]); return r && `${r[0].qty}|${r[0].unit}|${r[0].unitPrice}|${r[0].amount}`; };
  eq('amount only', L({ amount: 60 }), '1|vnt.|60|60');
  eq('comma', L({ amount: '54,60' }), '1|vnt.|54,60|54,60');
  eq('qty and price', L({ quantity: 2, unit: 'val.', unit_price: 30 }), '2|val.|30|');
  eq('qty and amount', L({ quantity: 2, amount: 61 }), '2|vnt.|30.50|61');
  eq('does not divide', L({ quantity: 3, amount: 10 }), '3|vnt.||10');
  eq('price and amount', L({ unit_price: 30, amount: 90 }), '3|vnt.|30|90');
  eq('price only', L({ unit_price: 30 }), '1|vnt.|30|');
  eq('contradiction', L({ quantity: 2, unit_price: 30, amount: 70 }), null);
  eq('zero quantity', L({ quantity: 0, amount: 70 }), null);
  const { letterChoices, cleanLetter } = await c.load('ai-letter.js');
  const none = { invoice_email_subject: null, invoice_email_body: null, reminder_language: null, business_country: 'LT' };
  const inv = { name: 'Jonas', amountCents: 6000, dueDate: '2027-01-15', lines: [{ description: 'Konsultacija', qty: 2, amount: 6000 }] };
  const ids = (m, p) => letterChoices(m, inv, p).map(x => x.id).join();
  const mine = { ...none, invoice_email_body: 'Labas {name}, iki {due}' };
  eq('only standard', ids(none), 'standard');
  eq('own first', ids(mine), 'mine,standard');
  eq('prepared first', ids(mine, { body: 'x' }), 'prepared,mine,standard');
  eq('own filled', letterChoices(mine, inv)[0].body, 'Labas Jonas, iki 2027-01-15');
  eq('number left open', letterChoices(none, inv)[0].subject, 'Sąskaita {invoice}');
  eq('breakdown', letterChoices(none, inv)[0].body.includes('Konsultacija (2) - 60.00 EUR'), true);
  eq('english', letterChoices({ ...none, business_country: 'GB' }, inv)[0].subject, 'Invoice {invoice}');
  eq('subject one line', cleanLetter({ subject: 'a\r\nBcc: x', body: 'b' }).subject, 'a Bcc: x');
  for (const [k, v] of [['empty', { subject: ' ', body: 'b' }], ['no body', { subject: 'a' }], ['long', { subject: 'a', body: 'b'.repeat(5001) }], ['null', null]]) eq(`letter ${k}`, cleanLetter(v), null);
  const { cleanPurpose, buildManualInvoice } = await c.load('invoice-manual.js');
  const { toInvoiceDoc } = await c.load('invoice-issue.js');
  eq('purpose capital', cleanPurpose('  už\n konsultaciją '), 'Už konsultaciją');
  eq('purpose long', cleanPurpose('a'.repeat(200)).length, 140);
  const doc = extra => toInvoiceDoc(buildManualInvoice({ payerName: 'J', lines: [{ description: 'x', amount: '5' }], ...extra }).invoice, {}, {}).paymentPurpose;
  eq('purpose stated', doc({ paymentPurpose: 'Už konsultaciją' }), 'Už konsultaciją');
  eq('purpose beats name', doc({ paymentPurpose: 'Už A', subjectName: 'Rytis Černiauskas' }), 'Už A');
  eq('purpose from name', doc({ subjectName: 'Rytis Černiauskas' }), 'Už Rytį Černiauską');
  eq('purpose none', doc({ paymentPurpose: '' }), null);
  const { letterTemplates } = await c.load('ai-letter.js');
  eq('list letter keeps tokens', letterTemplates(none)[0].body.includes('{amount}'), true);
  eq('list letter order', letterTemplates(mine, { body: 'x' }).map(x => x.id).join(), 'prepared,mine,standard');
  const { checkInvoice, repeats } = await c.load('ai-invoice-input.js');
  const now = Date.parse('2026-12-30T10:00:00Z');
  const one = (x, uses = false) => { const r = checkInvoice({ customer_name: 'Jonas', due_date: '2027-01-15', lines: [{ description: 'x', amount: 5 }], ...x }, uses, now); return r.ok ? 'ok' : r.error; };
  eq('one ok', one({}), 'ok');
  for (const [k, x, want] of [['no date', { due_date: undefined }, 'due_date is required'], ['past', { due_date: '2026-12-01' }, 'due_date is in the past'],
    ['unreal', { due_date: '2027-02-30' }, 'due_date is not a real'], ['email', { customer_email: 'x' }, 'customer_email'], ['sum', { lines: [{ description: 'x', quantity: 2, unit_price: 3, amount: 7 }] }, 'Quantity times']])
    eq(`one ${k}`, one(x).startsWith(want), true);
  eq('purpose asked', one({}, true).startsWith('Ask the user what payment purpose'), true);
  eq('purpose empty is an answer', one({ payment_purpose: '' }, true), 'ok');
  eq('repeats', repeats([{ name: 'A', cents: 1 }, { name: 'a ', cents: 1 }, { name: 'A', cents: 2 }]).join(), '1');
  // The promise on the consent page: read and prepare, nothing else.
  const tools = [...readFileSync('lib/ai-tools.ts', 'utf8').matchAll(/registerTool\('([^']+)'/g)].map(m => m[1]).join();
  eq('tools', tools, 'find_invoices,month_summary,prepare_invoice,prepare_invoices,invoice_draft_status,list_payment_links,prepare_payment_link');
  eq('tools never confirm', /confirmDraft|\/resend|\/send/.test(readFileSync('lib/ai-tools.ts', 'utf8')), false);
} finally { c.cleanup(); }
console.log(failures ? `${failures} of ${n} failed` : `ok - ${n} cases`);
process.exit(failures ? 1 : 0);
