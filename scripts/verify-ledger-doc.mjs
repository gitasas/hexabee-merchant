// Pins lib/ledger-invoice-doc.ts and the Rivilė layout (2026-11-28).
// Run: npm run verify:ledger-doc. Renders SB „Žaluma"'s Ž260359 from the shape
// a ledger row holds and checks the figures the document and the pay link must
// agree on. Writes the PDF to .verify-ledger-doc/ only while running.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = join(process.cwd(), '.verify-ledger-doc');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'package.json'), '{"type":"module"}\n');
let failures = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

try {
  execFileSync('npx', ['tsc', 'lib/ledger-invoice-doc.ts', 'lib/invoice-pdf.ts', '--outDir', out, '--module', 'esnext',
    '--target', 'es2020', '--moduleResolution', 'bundler', '--skipLibCheck'], { stdio: 'inherit' });
  const pdfJs = join(out, 'invoice-pdf.js');
  writeFileSync(pdfJs, readFileSync(pdfJs, 'utf8').replaceAll("'./pdf-font'", "'./pdf-font.js'"));
  const m = await import(pathToFileURL(join(out, 'ledger-invoice-doc.js')).href);
  const pdf = await import(pathToFileURL(pdfJs).href);

  const settings = {
    business_name: 'Sodininkų bendrija "ŽALUMA"', company_code: '191518644', iban: 'LT307044060008002834',
    invoice_address: 'Vilniaus m. sav., Vilniaus m. sav. teritorija', invoice_bank_name: 'SEB',
    invoice_bank_code: '70440', invoice_swift: 'CBVILT2X', invoice_issuer_name: 'Brigita Sprindienė',
    invoice_layout: 'rivile', is_vat_payer: false, invoice_vat_code: null, invoice_vat_rate: null,
    invoice_amounts_include_vat: null, invoice_number_prefix: null, invoice_number_format: null,
    invoice_import_mapping: null, blockers: [],
  };
  const row = {
    id: 'x', invoice_number: 'Ž260359', amount: 60, currency: 'EUR', issue_date: '2026-07-09', due_date: '2026-08-08',
    payer_name: 'Ieva Kaminskienė', payer_email: 'irkuskinas@gmail.com', payer_phone: '37068552661',
    payer_address: 'Žalumos 14-oji g. 7', payer_code: 'Z2193', payment_purpose: 'Ž260359 Z2193 Ieva Kaminskienė',
    line_items: [
      { description: 'Metinis Bendrijos sąnaudų kompensavimo ir administravimo mokestis', qty: 6, amount: '60.00', code: '00001', unit: 'a', price: '10.0000' },
      { description: 'Mokestis už 2026m. 01-06 mėn.', qty: null, amount: null },
    ],
  };

  const doc = m.ledgerInvoiceDoc(row, settings);
  eq('the layout in force is Rivilė', doc.layout, 'rivile');
  eq('a text line is kept and carries no amount', [doc.lines[1].textOnly, doc.lines[1].amount], [true, 0]);
  eq('buyer code and address reach the document', [doc.buyer.companyCode, doc.buyer.address], ['Z2193', 'Žalumos 14-oji g. 7']);
  const r = await pdf.renderInvoicePdf(doc);
  eq('the document says what the pay link charges', r.payable, 6000);
  eq('the Lithuanian font registered', r.unicode, true);

  const part = m.ledgerInvoiceDoc({ ...row, amount: 25 }, settings);
  const rp = await pdf.renderInvoicePdf(part);
  eq('part already paid in Rivilė: payable is what is still owed', [rp.payable, part.balanceLabel, part.openingBalance], [2500, 'paid', -3500]);

  eq('the price prints only when it multiplies out',
    [pdf.exactPricePrintable(doc.lines[0]), pdf.exactPricePrintable({ ...doc.lines[0], amount: 5460 })], [true, false]);
  eq('total in words as Rivilė writes it',
    [pdf.amountInWordsRivile(6000), pdf.amountInWordsRivile(104340), pdf.amountInWordsRivile(2101)],
    ['Šešiasdešimt eurų', 'Vienas tūkstantis keturiasdešimt trys eurai 40 ct', 'Dvidešimt vienas euras 01 ct']);
  eq('standard layout when asked, carrying the purpose',
    [m.ledgerInvoiceDoc(row, settings, 'standard').layout, m.ledgerInvoiceDoc(row, settings, 'standard').paymentPurpose],
    ['standard', 'Ž260359 Z2193 Ieva Kaminskienė']);
  eq('a VAT payer: Rivilė amounts already include VAT, the total is not grossed up again',
    (await pdf.renderInvoicePdf(m.ledgerInvoiceDoc(row, { ...settings, is_vat_payer: true, invoice_vat_rate: 21 }))).payable, 6000);
  writeFileSync(join(process.env.OUT_PDF || out, 'Z260359.pdf'), r.bytes);
} finally {
  if (!process.env.OUT_PDF) rmSync(out, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall pass');
process.exit(failures ? 1 : 0);
