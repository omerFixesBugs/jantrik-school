# Calendars: the Hijri date (madrasa pack 1c)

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
  `{ showHijri, hijriAdjustDays }` (400 for anything but −1, 0, 1). A save that changes something is
  audited (`audit_logs.entity = 'calendar_settings'`, old and new values, the editor); an unchanged
  save writes nothing.
- **Everyone reads it** in `GET /me/context` → `calendar: { showHijri, hijriAdjustDays }`, guardians
  too, so every screen formats alike.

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

## Demo and tests

- The demo madrasas (`nur-madrasa`, a QAWMI institute, and `aliya-madrasa`, an ALIYA one) show the
  Hijri date from their type's default; the seed writes no calendar row.
- `packages/shared/src/hijri.test.ts`: every day against ICU, the edges, the Bangladesh days, the
  adjustment across month and year ends, the formats, the request schema.
- `packages/db/test/calendar-rls.test.ts`: isolation between institutes, one row each, no DELETE,
  column grants, the CHECK, the types' defaults.
- `apps/api/test/calendar.e2e-spec.ts`: the defaults per type, the save and its audit, roles, bad
  values, `/me/context` for every member.
- `apps/web/e2e/hijri.spec.ts`: the madrasa owner moves the day and the dashboard follows (bn at
  390 px, en at 1366 px); an NCTB school shows none.
