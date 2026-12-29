/** The receipt page is public: the address on it must stay masked (npm run verify:mask-email). */
import { compileLib } from './compile-lib.mjs';
const lib = compileLib(['lib/mask-email.ts'], '.verify-mask');
const { maskEmail } = await lib.load('mask-email.js');
let bad = 0;
for (const [input, want] of [
  ['gytis@gmail.com', 'g***@gmail.com'], ['a@b.lt', 'a***@b.lt'], [' Jonas.P@imone.lt ', 'J***@imone.lt'],
  ['', null], ['nera-eta', null], ['a@b', null], ['x@y.lt, z@y.lt', null],
]) {
  const got = maskEmail(input);
  if (got !== want) bad++;
  console.log(got === want ? 'ok  ' : 'FAIL', JSON.stringify(input), got);
}
lib.cleanup();
process.exit(bad ? 1 : 0);
