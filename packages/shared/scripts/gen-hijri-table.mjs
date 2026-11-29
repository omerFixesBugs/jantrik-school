/* global console, process */
// Dev only (docs/calendar.md): prints the Umm al-Qura month table that packages/shared/src/hijri.ts
// keeps as data (MP-24), read from this Node's ICU (`islamic-umalqura`). Run it, paste the output
// over HIJRI_EPOCH … MONTH_LENGTHS in hijri.ts, and run `pnpm --filter @jantrik/shared test`
// (hijri.test.ts checks every day of the table against ICU again).
//
//   node packages/shared/scripts/gen-hijri-table.mjs [firstYear=1440] [lastYear=1480]
const firstYear = Number(process.argv[2] ?? 1440);
const lastYear = Number(process.argv[3] ?? 1480);

const umalqura = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
});
const parts = (ms) => {
  const out = {};
  for (const p of umalqura.formatToParts(new Date(ms))) {
    if (p.type === 'day' || p.type === 'month' || p.type === 'year') out[p.type] = Number(p.value);
  }
  return out;
};

const DAY = 86_400_000;
// Find 1 Muharram of the first year: start near it (1 January of the Gregorian year firstYear +
// 579), walk back a month at a time into the year before it, then forward a day at a time to the
// first day of the first year, which is its 1 Muharram.
let ms = Date.UTC(firstYear + 579, 0, 1);
while (parts(ms).year >= firstYear) ms -= 30 * DAY;
while (parts(ms).year < firstYear) ms += DAY;
if (parts(ms).month !== 1 || parts(ms).day !== 1) throw new Error('not 1 Muharram');
const epoch = new Date(ms).toISOString().slice(0, 10);

const years = [];
let year = firstYear;
let bits = '';
let monthStart = ms;
for (;;) {
  const next = ms + DAY;
  const p = parts(next);
  if (p.day === 1) {
    bits += Math.round((next - monthStart) / DAY) === 30 ? '1' : '0';
    monthStart = next;
    if (p.month === 1) {
      years.push(`  '${bits}', // ${year}`);
      bits = '';
      year = p.year;
      if (year > lastYear) break;
    }
  }
  ms = next;
}

console.log(`/** 1 Muharram ${firstYear} AH (Umm al-Qura). */`);
console.log(`export const HIJRI_EPOCH: IsoDate = '${epoch}';`);
console.log(`const FIRST_YEAR = ${firstYear};`);
console.log('const MONTH_LENGTHS = [');
for (const line of years) console.log(line);
console.log('];');
