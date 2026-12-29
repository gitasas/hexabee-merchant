/**
 * The portal's HexaBee fee against the invoice's (npm run verify:hexabee-fee).
 * The same figures are pinned in hexabee-backend/scripts/check_hexabee_fee.py.
 */
import { compileLib } from './compile-lib.mjs';

const lib = compileLib(['lib/hexabee-fee.ts'], '.verify-hexafee');
const { montonioFeeEur, montonioFeesTotal } = await lib.load('hexabee-fee.js');
const rows = (n, month, reduced) => Array.from({ length: n }, () => ({ created_at: `${month}-05T10:00:00Z`, reduced_fee: reduced }));
let bad = 0;
const check = (name, got, want) => { const ok = got === want; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `${got} != ${want}`); };

check('full price', montonioFeeEur(false), 0.39);
check('no answer means full price', montonioFeeEur(undefined), 0.39);
check('reduced price', montonioFeeEur(true), 0.369);
check('24 full', montonioFeesTotal(rows(24, '2026-10', false)), 9.36);
check('95 reduced', montonioFeesTotal(rows(95, '2026-12', true)), 35.05);
check('11 reduced', montonioFeesTotal(rows(11, '2026-12', true)), 4.06);
check('a month at each price', montonioFeesTotal([...rows(1, '2026-11', false), ...rows(95, '2026-12', true)]), 35.44);
check('two reduced months round apart, as two invoices do', montonioFeesTotal([...rows(5, '2026-11', true), ...rows(5, '2026-12', true)]), 3.68);
check('nothing paid', montonioFeesTotal([]), 0);
lib.cleanup();
process.exit(bad ? 1 : 0);
