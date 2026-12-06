# Calendars: the Hijri date (madrasa pack 1c) and the Hijri academic year

The owner's line (29 Nov 2026): "Hijri dates (display alongside Bangla/English dates; adjustable by
a day per institute, since local moon-sighting differs)." Plan:
[plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md) → PR 1c; decisions MP-24 to
MP-28 and MH-1 to MH-9 in [decisions-pending.md](decisions-pending.md).

**Display only.** Every stored date stays Gregorian (`date` columns, UTC instants). The Hijri date
is computed from the Gregorian day each time it is shown, on the server and in the browser alike.
The Bangla calendar date (বঙ্গাব্দ) is `formatBanglaCalendarDate` in `format.ts`, unchanged.

## The conversion (`packages/shared/src/hijri.ts`)

- **Umm al-Qura month lengths as data** (MP-24): one string per Hijri year 1440–1480 AH, a character
  per month ('1' = 30 days, '0' = 29), from 1 Muharram 1440 = 11 Sep 2018 to the end of Zilhaj
  1480 (21 Jun 2058). Generated once from Node's ICU (`islamic-umalqura`) and checked against ICU
  for **every day** of the table (`hijri.test.ts`). The app never asks ICU at run time: each phone and
  browser ships its own ICU, the three Islamic calendars disagree by a day, and the server and a
  phone could otherwise show different dates.
- **The Bangladesh base** (MP-25): Bangladesh's national moon-sighting committee usually starts a
  month a day after Saudi Arabia (Ramadan and both Eids in 2023–2025, all nine in the tests), so the
  date shown is **Umm al-Qura's date of the previous day** (verify with the Islamic Foundation's
  announcements).
- **The institute's day**: −1, 0 or +1 on top of the base (`hijri_adjust_days`), for an area whose
  announcement differs; anything else throws.
- **One Hijri date per Gregorian day** (MH-9, for the owner to confirm): the Hijri day
  traditionally starts at Maghrib (sunset), so a Gregorian day's evening already belongs to the
  next Hijri date; this maps each Gregorian day to one Hijri date, as newspaper mastheads do.
- **Outside the table, nothing** (`null`): never a guess. With the base looking a day back, the
  first day shown is 12 Sep 2018.

```ts
ummAlQuraDate('2026-11-29'); // { day: 19, month: 6, year: 1448 } (Saudi Arabia)
hijriDate('2026-11-29', 0); // { day: 18, month: 6, year: 1448 } (Bangladesh)
formatHijriDate('2026-11-29', 0, 'bn'); // "১৮ জমাদিউস সানি ১৪৪৮ হিজরি"
formatHijriDate('2026-11-29', 1, 'en'); // "19 Jamadius Sani 1448 AH"
```

Month names as Bangladesh writes them (MH-1): মুহাররম, সফর, রবিউল আউয়াল, রবিউস সানি, জমাদিউল
আউয়াল, জমাদিউস সানি, রজব, শাবান, রমজান, শাওয়াল, জিলকদ, জিলহজ; in English Muharram … Zilhaj
(Rabiul Awal, Jamadius Sani, Zilqad); `ar` names are kept for the Arabic UI that comes later. The
day and year are dates: Bangla digits in bn.

**Extending the table** (a test fails ten years before its end, from 2048):
`node packages/shared/scripts/gen-hijri-table.mjs 1440 1500`, paste its output over the generated
block in `hijri.ts`, run `pnpm --filter @jantrik/shared test`.

## The setting

- **`institute_types.show_hijri`** (template data, `templates.ts`): QAWMI and ALIYA on, the
  others off (MP-26, AL-9). No code checks a type: an NCTB school may turn it on, a madrasa off.
- **`calendar_settings`** (tenant, at most one row): `show_hijri`, `hijri_adjust_days` (CHECK −1..1),
  `updated_by_id`. Written on the first save; until then the type's default and no adjustment
  (no backfill, as `appearance_settings`). Database details: [database.md](database.md) → Hijri
  dates.
- **API** (module CORE, OWNER and ADMIN): `GET /setup/calendar`, `PUT /setup/calendar` with
  `{ showHijri, hijriAdjustDays, academicYearCalendar? }` (400 for anything but −1, 0, 1, or a
  calendar other than GREGORIAN and HIJRI). A save that changes something is audited
  (`audit_logs.entity = 'calendar_settings'` for the date, `'academic_year_settings'` for the year
  calendar: old and new values, the editor); an unchanged save writes nothing. Leaving
  `academicYearCalendar` out leaves it as it is.
- **Everyone reads it** in `GET /me/context` →
  `calendar: { showHijri, hijriAdjustDays, academicYearCalendar }`, guardians too, so every screen
  formats alike.

## Where it shows (MP-26)

The web's `useHijri()` (`lib/hooks.ts`) returns the formatted date, or null when the institute
does not show Hijri dates:

- the dashboard: a third pill beside the English and Bangla dates (the principal's hero, the
  teacher's and the guardian's greeting);
- the attendance register's day, after the full date;
- the holiday list (attendance settings), under each holiday's dates.

`/setup/calendar` (a setup tab, owners and admins): the switch, the −1/0/+1 control and a live
"today" preview from the server's today. The save updates the cached context, so every screen
moves at once.

Not in phase 1 (MP-27): Hijri holidays, a platform month confirmation, Hijri fees, Hijri dates on
printed documents and SMS.

## The Hijri academic year (build program item 1)

The owner (6 Dec 2026): "Hijri academic year (Shawwal to Shaban) as an option." Plan:
[plans/qawmi-structure.md](plans/qawmi-structure.md); decisions QS-5 to QS-10 and QS-14 in
[decisions-pending.md](decisions-pending.md).

- **The setting**: `academic_year_calendar`, GREGORIAN or HIJRI. The type's default is template
  data (`institute_types.academic_year_calendar`: QAWMI HIJRI, the others GREGORIAN); an institute's
  own choice is a row in `academic_year_settings` (tenant, at most one row, written on the first
  change, no backfill). Not a column of `calendar_settings`: that table's UPDATE is granted column
  by column, and a new column would need a grant change on an existing table (QS-5). Database
  details: [database.md](database.md) → Departments and the year calendar. Set on
  `/setup/calendar` ("শিক্ষাবর্ষ কোন বর্ষপঞ্জিতে": ইংরেজি | হিজরি), with the year "next year" would
  propose (after the current year; with none, the year in progress).
- **The year** (`packages/shared/src/hijri-year.ts`, pure): year H runs from **1 Shawwal H to the
  last day of Shaban H+1** (29 or 30 Shaban, as the month has), Ramadan being the holiday between
  two years, by the Bangladesh day and the institute's −1/0/+1 (`hijriAcademicYear`, built on
  `gregorianOfHijri`, the inverse of `hijriDate`). Year 1447: 21 March 2026 to 8 February 2027 with
  no adjustment (Shaban 1448 has 30 days in the table). Outside the table (H before 1440 or from
  1480), nothing.
- **What is proposed**: wherever the app proposes a new year (the year dialog in setup, the
  new-year wizard, the welcome wizard), a HIJRI institute gets that year (`proposeHijriYear`):
  after a year, the Hijri year whose 1 Shawwal is nearest the day after it ends (so an end moved a
  few days for the moon still gives the next year, and a January–December year is followed by the
  Hijri year starting nearest its end); with no year before it, the year in progress (in Ramadan
  the coming one). Adding a year when years exist follows the latest one, so the year already there
  is not proposed again. Named as every year's name is stored, in ASCII digits, with the era word
  in the institute's own language (`hijriAcademicYearName`, QS-7): "1447–1448 হিজরি" (a Bangla
  institute; a Bangla screen shows "১৪৪৭–১৪৪৮ হিজরি") or "1447–1448 AH". **Only a proposal**: both dates and the name stay editable, and the
  dialog says to change them when the moon is sighted on another day. Outside the table the
  Gregorian proposal (or nothing) is used.
- **Every stored date stays Gregorian**: an academic year is still `start_date`/`end_date`.

**Limits of a year that starts mid-month** (checked; none breaks, the fees module is unchanged):

- **Monthly dues stay by Gregorian month** (`feePeriods`): a Hijri year from 21 March 2026 to
  8 February 2027 has the periods March 2026 to February 2027, the first and the last a part of a
  month but charged as a whole one, as any year that starts mid-month already was. Hijri-month
  fees are later (Tier C).
- **Copying fee terms to the next year** adds one Gregorian year to their dates (`addYears`):
  after a Hijri year (354 or 355 days) the copies land about 11 days late against the new year;
  terms that fall outside it are counted in the copy's answer, and the office moves them.
- **Promotion** compares the years' start dates only, and the switch to the new year (the switch
  check) uses no dates: both work with a Hijri year (an API test creates one and runs the switch
  check on it).
- **The first year of a new institute** is made by the platform's new-institute form (January to
  December unless the operator types another); a Hijri institute adds its Hijri year in setup,
  where the proposal applies. The platform code is unchanged.
- The demo madrasa's year stays January–December 2026 (the seed's); its next year is proposed as
  ১৪৪৮–১৪৪৯ হিজরি.

## Demo and tests

- The demo madrasas (`nur-madrasa`, a QAWMI institute, and `aliya-madrasa`, an ALIYA one) show the
  Hijri date from their type's default; the seed writes no calendar row.
- `packages/shared/src/hijri.test.ts`: every day against ICU, the edges, the Bangladesh days, the
  adjustment across month and year ends, the formats, the request schema.
- `packages/shared/src/hijri-year.test.ts`: `gregorianOfHijri` against ICU, the Hijri year for
  every year of the table and every adjustment (both ends, 29 and 30 Shaban, the edges), the
  proposals, the names, the fee periods of a Hijri year.
- `packages/db/test/calendar-rls.test.ts`: isolation between institutes, one row each, no DELETE,
  column grants, the CHECK, the types' defaults.
- `apps/api/test/calendar.e2e-spec.ts`: the defaults per type, the save and its audit, roles, bad
  values, `/me/context` for every member.
- `apps/web/e2e/hijri.spec.ts`: the madrasa owner moves the day and the dashboard follows (bn at
  390 px, en at 1366 px); an NCTB school shows none.
- The year calendar: `packages/db/test/departments-rls.test.ts` (`academic_year_settings`:
  isolation, one row, no DELETE, column grants, the types' defaults),
  `apps/api/test/departments.e2e-spec.ts` (the defaults, the save and its audit, roles, a proposed
  Hijri year created and the switch check run on it), `apps/web/e2e/departments.spec.ts` (the
  madrasa's next year proposed in the dialog).
