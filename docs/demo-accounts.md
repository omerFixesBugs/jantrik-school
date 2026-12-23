# Demo accounts (development only)

`pnpm db:seed` (or `pnpm db:reset`) creates these. **Never on a real database:** the seed
refuses `NODE_ENV=production`. Every password below is `Jantrik@2026`. OTP codes are printed in
the API log (`SMS_PROVIDER=console`).

The public demo server holds the same institutes, reset every night, with one-tap sign-ins and an
inbox for the guardians' codes: [deploy-demo.md](deploy-demo.md).

`pnpm db:seed` skips an institute that already exists, so demo data added to the seed later (such
as the admission, promotion, notice and online payment data below) reaches an existing local
database only through `pnpm db:reset`, which drops it first (README → Resetting the dev database).

## Institutes

| Who             | Phone         | Login           | Institute                                                                         |
| --------------- | ------------- | --------------- | --------------------------------------------------------------------------------- |
| Owner           | `01711000001` | password or OTP | শাপলা উচ্চ বিদ্যালয় (Shapla High School)                                         |
| Teacher         | `01711000002` | password or OTP | Shapla, class teacher of ষষ্ঠ শ্রেণি ক, also collects fees (TEACHER + ACCOUNTANT) |
| Admin           | `01711000003` | password or OTP | Shapla (setup, voids, reminders)                                                  |
| Accountant      | `01711000004` | password or OTP | Shapla (fee counter, closing, bKash/Nagad)                                        |
| Owner           | `01511000001` | password or OTP | আলো কোচিং সেন্টার (Alo Coaching Centre)                                           |
| Teacher at both | `01911000999` | password or OTP | Shapla and Alo (gets the institute picker)                                        |
| Guardian        | `01811000101` | OTP only        | father of two Shapla students (Tasnim, Tahmid)                                    |
| Guardian        | `01811000102` | OTP only        | mother of Tasnim (Shapla)                                                         |
| Owner           | `01331000001` | password or OTP | নূরুল উলূম কওমি মাদ্রাসা (Nurul Uloom Qawmi Madrasa, `nur-madrasa`)               |
| Teacher (ustad) | `01331000002` | password or OTP | the madrasa, class teacher of মীযান ক and of the Hifz halaqa                      |
| Accountant      | `01331000003` | password or OTP | the madrasa's donations (receive, print, closing; no voids or payouts); the bazar |
| Guardian        | `01831000111` | OTP only        | father of Anas (the madrasa's Hifz halaqa, roll 1)                                |
| Guardian        | `01831000113` | OTP only        | father of Muaz (the madrasa's Hifz halaqa, roll 3; the Hifz register)             |
| Teacher         | `01331000004` | password or OTP | the madrasa's Urdu kitab teacher of মীযান ক (lesson evaluation)                   |
| Guardian        | `01831000101` | OTP only        | father of Abdullah (the madrasa's মীযান ক, roll 1; lesson evaluation)             |
| Owner           | `01341000001` | password or OTP | দারুল হুদা আলিয়া মাদ্রাসা (Darul Huda Aliya Madrasa, `aliya-madrasa`)            |
| Teacher         | `01341000002` | password or OTP | the Aliya madrasa, class teacher of দশম শ্রেণি ক (the class diary)                |
| Guardian        | `01841000101` | OTP only        | mother of Fatema (the Aliya madrasa's দশম শ্রেণি ক, roll 1; the class diary)      |

**Setting a password (staff only).** Sign in as any staff account above (with the code or the
demo password), open the user menu → "পাসওয়ার্ড" / "Password", send the code (it is printed in the
API log), then type it and the new password twice. The new password must be 10 to 128 characters
and must not contain the phone number, the institute's name (or a word from it such as শাপলা) or a
common password. Your other sessions of that account are signed out; this browser stays signed
in. Guardians have no such menu item: they sign in with a code only.

## Platform (Jantrik staff, `/platform`)

| Who            | Phone / email                            | Login                               |
| -------------- | ---------------------------------------- | ----------------------------------- |
| Platform admin | `01700000001` / `platform@jantrik.local` | password, then an authenticator app |

- The seeded platform admin has no authenticator yet. The first sign-in at `/platform/login`
  shows a QR code: scan it with any authenticator app (Google Authenticator, Microsoft
  Authenticator, Aegis…), type the code, and save the 10 backup codes shown once.
- The seed allows that set-up for 30 days. If the window has passed, run `pnpm db:seed` again
  (it reopens it while the admin is not set up).
- Lost the authenticator in development? Run
  `pnpm platform:admin reset-2fa --phone 01700000001 --reason "dev reset"` (it builds the db
  package first), then sign in again.
- Real platform admins are created with `pnpm platform:admin` (see [platform.md](platform.md)).

## Fees (Shapla)

The seed sets up fees for Shapla: admission, monthly tuition (৳10 a day late, at most ৳100),
two exam terms and a session fee; amounts for classes 6 and 9 (science group: its own tuition);
dues from the month two months before the seed date (within 2026); a 50 % sibling rule on
tuition (Tasnim and Tahmid are **suggested**, not confirmed: confirm them under Fees → Setup →
Siblings); a half free studentship for Arpita; bKash `01711000901` and Nagad `01711000902` as the
institute's numbers. Dues appear when a student's fees are first opened (or after the nightly
run); the seed makes them only for the three children whose online payments wait for review
(below). Demo students count as admitted on 1 January 2026 (the start of the demo year), so
they owe from the start month and no admission fee; a student admitted now pays it. Alo has FEES switched on but nothing set up (the empty states).

## Exams (step 10)

- **Shapla:** Nasrin (`01711000002`) enters Bangla and Maths in ষষ্ঠ শ্রেণি ক; Sharmin
  (`01911000999`) every subject of নবম শ্রেণি ক. Tahmid takes Biology as compulsory and Higher Maths
  as his 4th subject. Two rooms, কক্ষ ১০১ and কক্ষ ১০২.
  - **Half-yearly exam 2026** (June, classes 6 and 9): published, with a part failed, an absent
    paper, a 5.00 reached with the 4th-subject bonus, a Bangla pass that holds only under the
    combined rule, a merit tie broken by total marks, and Tasnim's remark. Guardians see it.
  - **Annual exam 2026** (November): open, every sheet locked except **6 ক Bangla** (Nasrin) and
    **9 ক English** (Sharmin), left empty to try marks entry; seated in both rooms.
  - **Question bank:** class 6 Maths has three chapters, 32 MCQs (one with statements) and 8 NCTB
    creative questions of 10 marks, written by Nasrin: enough for the annual exam's Maths paper
    (পরীক্ষা → প্রশ্নপত্র: 30 MCQs, "any 7" of 8 creative questions), which Nasrin builds and the
    owner or Rafiqul locks and prints. No paper is seeded.
- **Alo:** Maths and Physics have parts (MCQ 25 + written 25); **Model test 1** is published in
  marks mode, with Sakib and Nusrat tied on marks (the lower roll takes the higher place).
  HSC 1st year's Physics, Chemistry and English have the same parts, and its **Annual exam 2026**
  (3–6 October) is published in marks mode: Tanjila first, Imran, Sumi, and Mahmudul fails Physics
  MCQ (6 of 25). It is what makes the batch ready for promotion (below).

## Devices (step 11)

- **Shapla** has two ZKTeco devices, both in and out (BOTH): **প্রধান ফটক** (serial
  `DEMO00000001`) and **শিক্ষকদের কক্ষ** (`DEMO00000002`). They are registered when the seed runs
  and have never connected, so the first address that connects within 24 hours (the simulator on
  this PC) is trusted by itself. Later than that, trust it once on the Devices page (the setup
  guide asks "Is this your institute's internet connection?"); until then no commands reach the
  device.
- **Device IDs** for everyone: each student gets the digits of their code (`SHS-2026-0001` →
  `20260001`; ষষ্ঠ শ্রেণি ক rolls 2–27 are `20260102`–`20260127`), and the staff get numbers from
  9001 in the order they were added: Abdul Karim `9001`, Nasrin `9002`, Rafiqul `9003`, Shahana
  `9004`, Sharmin `9005`. Nothing is on the devices yet (People and device IDs → Send to
  devices).
- **RFID cards** (phase 2 item 9b-1): the first ten students by code hold cards `3510000101` to
  `3510000110`, Nasrin `3510000111` and Rafiqul `3510000112` (Attendance → Cards, a student's
  page, the staff list's card icon; owners and admins only).
- **A card kiosk** (phase 2 item 9b-2), "Office card kiosk": **অফিসের কার্ড কিয়স্ক** (gate অফিস,
  BOTH: entries before 12:00, exits from then on), never opened. Open it from the sidebar's
  **Card kiosk** (owner, admin or a STAFF account) and press Start. It needs a USB reader, or a
  tool that types a number and Enter at reader speed (every character and the Enter within half a
  second): typing by hand is ignored on purpose. The ten students and two staff with cards tap in
  and out;
  **Tap to assign** gives cards to the rest. With an active kiosk, a student with a card and a
  device ID counts as able to punch for the cutoff.
- **A month of staff attendance:** in and out punches at শিক্ষকদের কক্ষ for the working days of
  the 30 days before the seed date, judged by the office hours 08:00–16:00 (10 minutes' grace
  each way). Some days are late (in after 08:10); Nasrin and Rafiqul each leave early once (3rd
  and 12th working day back); Sharmin has a sick leave entered by Rafiqul (অসুস্থতার ছুটি, 8th);
  Shahana did not punch on the 4th (absent). With the e2e date 2026-10-21 those are 18 Oct,
  7 Oct, 12 Oct and 17 Oct. Abdul Karim's attendance is not kept (an owner's, by default). Staff
  count from the first day of that month, so the staff report shows earlier days empty.
- No student punches and no device registers: **auto-mark and the entry/exit SMS are off**, so
  today's registers are still taken by hand.
- **Alo** has no devices (the empty states).

Playing with the simulator in development: run `pnpm dev` (the receiver listens on port 4080),
then in a second terminal `pnpm device:sim listen --sn DEMO00000001` (the device connects, gets
trusted and polls for commands every 30 s; `--interval 5` polls faster; Ctrl+C stops it), and in
a third send a morning of arrivals for ষষ্ঠ শ্রেণি ক:

```sh
pnpm device:sim morning --sn DEMO00000001 --pins 20260102-20260127 --from 07:30 --minutes 40
```

One staff punch: `pnpm device:sim punch --sn DEMO00000002 --pin 9002` (add `--out` for an out
punch, `--at 16:05` for a time). `pnpm device:sim --help` lists every command.

**Watching the device close a register.** Switching auto-mark on is not enough on its own: with
auto-mark on, the device closes a section's register only once **every active student of that
section has an ID confirmed on a device**. Until then the today page shows it held back as not
on a device (`NOT_ON_DEVICE`), with the count. After a seed nothing is on the devices, so:

1. Keep `pnpm device:sim listen --sn DEMO00000001` running.
2. On the Devices page, **Send people to this device** for প্রধান ফটক and wait until its pending
   count is 0 (the simulator prints "Users on device"; it takes 20 names per poll). One device is
   enough. The People page's "Send to devices" sends to শিক্ষকদের কক্ষ too, which never connects,
   so that list keeps showing "Sending".
3. Send the morning's arrivals (above). At least half of the section's active students must have
   punched in, and the device must have called in within 15 minutes (`listen` does that).
4. Switch auto-mark on in the attendance settings, and set the cutoff minutes so the cutoff of
   ষষ্ঠ শ্রেণি ক (morning shift, starts 07:00; cutoff 08:00 by default) falls a few minutes from
   now. It can be at most 300 minutes after the start (12:00).

Sending people to the device, the first punch and saving the settings with auto-mark on each list
Shapla for the minute job (after a seed it is not listed: [devices.md](devices.md) → Processing
punches). The register is written within a minute of the cutoff; with the absent SMS switched
on, they show in the `pnpm dev` console after the correction delay. The device closes a register
by itself only until an hour after the cutoff (13:00 at the latest for this section); later, or
while it is held back, an owner or admin can **Take from the device** on the today page.

## Sprint 1 modules: where the demo data is

Admission and promotion are at **Alo**: the end-to-end suite makes its own admission cycles and
creates the next year at Shapla, so seeded ones there would change what it finds. Notices are at
both; the broadcast and the online payments at Shapla (Alo has no fee setup). Nothing here sends an
SMS, queues a job or asks SSLCommerz.

### Admission (Alo, sign in as `01511000001`)

**ভর্তি ২০২৭: নতুন ব্যাচ** (Admission 2027: new batches): **open**, for the 2027 session, with the
admission test; the form takes applications from 1 October to 31 December 2026
(`/apply/alo-coaching`). Fifteen applications, numbered `2027-0001` to `2027-0015` (the counter
goes on from 15), online and walk-ins, with guardians' phones `01555000101`–`01555000115`:

- **HSC 1st year** (4 seats, closed to new applications): the test was on Saturday 17 October
  (full marks 100, pass 40), rolls 1–9, scores entered, and the **merit list published** (version
  1, 19 October; the result SMS not sent yet). Selected: Farzana (1st), Nadia and Abir (81 each:
  the older first), Rakibul; waitlisted: Tania (1), Shuvo (2); rejected by the test: Imrul (not
  selected), Mehjabin (below the pass marks), Siam (absent). Before the rolls the office rejected
  Junayed (no SSC marksheet) and Mousumi withdrew. Approving a selected applicant makes the student
  in 2027's HSC Batch 1; "move up" needs a seat freed first (withdraw a selected one).
- **Class 10 (SSC)**: still open; the test is on Saturday 12 December (full marks 50, pass 20).
  Two applications submitted, two shortlisted, no rolls yet: issue them on the test page.

### Promotion and the new year (Alo)

- **2027** exists (not current) with Alo's batches copied (SSC Batch A in Class 10, HSC Batch 1 in
  HSC 1st year), plus HSC Batch 1 in HSC 2nd year. No run is made and the current year stays 2026.
- **HSC 1st year is ready for a run** (Setup → Promotion and the new year): its annual exam is
  published, so the run orders by merit and its defaults come from the results: Tanjila, Imran and
  Sumi are promoted into HSC 2nd year, HSC Batch 1; Mahmudul (failed) repeats HSC 1st year, HSC
  Batch 1. Alo has four HSC students: Imran (`ALO-26-003`), Tanjila (`ALO-26-004`), Mahmudul
  (`ALO-26-005`) and Sumi (`ALO-26-006`).
- Class 10 has no annual exam: its run promotes everyone "with no result" into HSC 1st year
  without a batch, and the switch check names it.

### Notices and broadcasts

- **Shapla** (Notices → Manage), one in each state: a guardians' notice for **নবম শ্রেণি** (the
  parents' meeting on the first Saturday five days after the seed date, on the board until then);
  a **draft** (winter holidays); **scheduled** (the sports day, three days after the seed by the
  real clock, pinned); **expired** (the half-yearly routine, May–June); **withdrawn** (a teachers'
  workshop, with the reason). No seeded notice is on a staff member's board.
- **Alo**: the Model test 2 routine for everyone (pinned) and an HSC 1st year guardians' meeting,
  both on the board.
- **Broadcast** (Shapla, Broadcasts): a **draft** to class 9's primary guardians, made from the
  meeting notice (2 SMS each). Never previewed, scheduled or sent: no job and no SMS row.

### Online payments (Shapla, Fees → Online payments → to check)

The SSLCommerz account exists but is not set up (no store, off). Four items wait in the review
queue (the dashboard's "to check" tile and the fees tab count show them), with made-up gateway
references (`DEMO-VAL-…`, `DEMO-BANK-…`, `DEMO-SESSION-…`, and `DEMSEED` in our `tran_id`); their
dues (tuition of the oldest months, with the late fine) are generated by the seed:

- **Sabbir** (`SHS-2026-0109`, 6 ক roll 9), card, in full, **risky** (risk level 1);
- **Maria** (`SHS-2026-0108`, roll 8), bKash for two months, **৳100 less** than asked
  (amount mismatch);
- **Fariha** (`SHS-2026-0110`, roll 10), cancelled on the gateway and closed, then paid by Nagad
  minutes later (**late success**);
- a **money item**: ৳500 by bKash that no checkout of ours made (unmatched): refund it outside.

Each payment's guardian (`01811000708`–`01811000710`) is its payer. As OWNER or ADMIN, apply a
payment to dues or record it as refunded outside (the money item: refunded outside only; all four
hold money, so none can be dismissed). "Check with SSLCommerz" needs the store set up first.

### The class routine (build program item 9, Shapla and the Qawmi madrasa)

After a reseed, ক্লাস রুটিন (`/routine`) has one version from the year's first day in **Shapla**: a
morning bell (07:30–11:50, six periods and a টিফিন break) and a day bell (12:40–17:00, the same),
rooms ১০১, ১০২, ১০৩ and বিজ্ঞান ল্যাব, and the weeks of ষষ্ঠ শ্রেণি ক (Nasrin Akter and Rafiqul Islam,
room ১০১), নবম শ্রেণি ক (Sharmin Sultana and Abdul Karim, room ১০২) and ষষ্ঠ শ্রেণি খ (day shift;
Nasrin Akter and Sharmin Sultana, room ১০১), teachers taking turns period by period, so nothing
clashes. Nasrin Akter (`01711000002`) sees both shifts in আমার রুটিন and today's classes on her
dashboard; a guardian of a ষষ্ঠ ক child sees the day's classes on the child's card. In the **Qawmi
madrasa** one bell (08:00–11:20, four periods and a নাশতা break), a দরসখানা ১ and মীযান ক's kitab
week by the ustad (`01331000002`), the Urdu kitab by its own teacher (`01331000004`). Sign in as the
owner to edit a week or the bell (বেল, কক্ষ ও সংস্করণ). `apps/web/e2e/routine.spec.ts` signs in as
Shapla's owner and Nasrin Akter (password); it makes a version from 1 November 2026, and on a retry
first deletes that version.

### Staff leave (build program item 10a, every demo institute)

After a reseed, ছুটি (`/leave`) has the usual types in every demo institute (নৈমিত্তিক ছুটি 10
days, অসুস্থতাজনিত ছুটি 14, বিনা বেতনে ছুটি with no limit). In **Shapla**, Sharmin Sultana
(`01911000999`) has a two-day sick leave a week after the seed day, approved by the owner, and
Shahana Parvin (`01711000004`) a one-day casual leave two weeks ahead waiting for a decision: the
owner (`01711000001`) or the admin Rafiqul Islam (`01711000003`) sees it under আবেদনগুলো and the
count beside ছুটি. `apps/web/e2e/staff-leave.spec.ts` signs in as Nasrin Akter (`01711000002`,
on a phone) and Rafiqul Islam (password): Nasrin applies for 19–20 October 2026, Rafiqul
approves; on a retry the API first refuses or withdraws an earlier run's application over those
days.

## The Qawmi madrasa (madrasa pack 1a, sign in as `01331000001`)

`nur-madrasa` comes from the QAWMI template (docs/madrasa.md): classes are জামাত and subjects কিতাব,
with Arabic names, grouped into four বিভাগ (নূরানী / মক্তব, নাযেরা, হিফযুল কুরআন, কিতাব; since build
program item 1, after a reseed), and new years are proposed by the Hijri calendar; ATTENDANCE, EXAMS,
(since 1b) HIFZ and (since build program item 2) LESSON_EVAL are on. Sections: মীযান ক (8 students, rolls 1–8),
হেদায়াতুন্নাহু ক (2) and the Hifz halaqa হিফয জামাত ক (5, since 1b); each student's guardian has a
phone of their own (`01831000101`–`01831000115`). The annual exam (3–8 October) is published for
মীযান in DIVISION mode with five kitabs: rolls 1–2 Mumtaz, 3–4 Jayyid Jiddan, 5 Jayyid, 6 and 8
Maqbul, and roll 7 (নাজমুল হুদা) Rasib by one failed kitab (25 in Farsi, 90 in the rest).
`apps/web/e2e/madrasa.spec.ts` and `departments.spec.ts` (which adds a department and a jamaat and
removes them again) sign in as the owner.

**Hifz (madrasa pack 1b, [hifz.md](hifz.md)):** HIFZ is on. The halaqa হিফয জামাত ক has five
students (rolls 1–5: আনাস বিন মালেক at 12 paras, যুবায়ের হাসান at 29, then 3, 0 and 7 paras
with para 5 weak; guardians `01831000111`–`01831000115`) and 15 working days of sabaq, sabqi and
amukhta heard by the ustad (`01331000002`, password or OTP); today is left to hear. Sign in as the
ustad and open হিফয; as Anas's father (`01831000111`, OTP) the child's card shows today's sabaq.
Only `apps/web/e2e/hifz.spec.ts` signs in as Anas's father.

**The Hifz register (build program item 5, [hifz.md](hifz.md) → The register):** the last five
working days' lessons carry a lokma count (older ones show "—", not recorded), most days have a
tilawat (some with the ustad's remark), and the two whole weeks before this one have a shabina for
the four students with paras memorised. As the ustad open হিফয → সাপ্তাহিক শবিনা, the day's and
the week's forms, and a student's মাসিক রিপোর্ট; as the owner, setup → হিফয holds the guardian
switch. `apps/web/e2e/hifz-register.spec.ts` signs in as the ustad (password), the owner and
Muaz's father (`01831000113`, OTP; only that spec), and turns the switch back on after.

**Daily lesson evaluation (build program item 2, [lesson-evaluation.md](lesson-evaluation.md)):**
LESSON_EVAL is on (after a reseed). The Urdu kitab of মীযান has two books, উর্দু কী পহেলী and উর্দু কী
দোসরী; মাওলানা আব্দুল করিম (`01331000004`, password or OTP) teaches it in মীযান ক as a subject teacher.
Four weeks of working-day marks for মীযান ক: মীযানুস সরফ (no books) by the ustad (`01331000002`) and
the first Urdu book by the Urdu teacher; today is left to mark. Sign in as either and open পাঠ
মূল্যায়ন (the Urdu teacher picks a book); as Abdullah's father (`01831000101`, OTP) the child's card
shows this month's marks. Only `apps/web/e2e/lesson-eval.spec.ts` signs in as these two.

**Board registration (build program item 7, [plans/board-registration.md](plans/board-registration.md)):**
under EXAMS (after a reseed), পরীক্ষা → বোর্ড নিবন্ধন has বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ (names in
Bangla, English and Arabic, its address) with six marhalas, each linked to the jamaat that usually
sits it: তাকমীল (দাওরায়ে হাদীস), ফযীলত (মেশকাত), সানাবিয়া উলইয়া (শরহে বেকায়া), মুতাওয়াসসিতা
(হেদায়াতুন্নাহু), ইবতিদাইয়্যাহ (পঞ্চম শ্রেণি) and হিফযুল কুরআন (হিফয জামাত). No Ilhaq number and no
exam year: add them (the year dialog proposes 1448 / 2027), then a list's markaz and fees, and
register হেদায়াতুন্নাহু ক's two students under মুতাওয়াসসিতা. The names and classes are to verify
with a Qawmi madrasa. `apps/web/e2e/board-registration.spec.ts` signs in as the owner (password),
does exactly that, and on a retry first removes its years, its extra marhala and the number.

## The Aliya madrasa (Aliya madrasa support, sign in as `01341000001`)

`aliya-madrasa`, দারুল হুদা আলিয়া মাদ্রাসা (a made-up name), comes from the ALIYA template
([aliya.md](aliya.md)): classes are শ্রেণি from Ibtedayi to Alim with Arabic names, subjects
বিষয়, NCTB's GPA. ATTENDANCE, EXAMS and DIARY (the class diary, [diary.md](diary.md); no entries
seeded) are on (no fees demo), and the dashboard shows the Hijri date (the type's default). Staff:
the owner মাওলানা আব্দুল কাদের (`01341000001`) and the teacher শফিকুল ইসলাম (`01341000002`, class
teacher of দশম শ্রেণি ক). Sections, student codes
`DHA-2026-0001` to `0011`, each student's guardian on a phone of their own (`01841000101`–
`01841000111`, OTP only):

- **দশম শ্রেণি ক** (Dakhil, rolls 1–6): Science ফাতেমা তুজ জোহরা (1), মুহাম্মাদ আরিফুল ইসলাম (2),
  সুমাইয়া বিনতে হাসান (3), তাওহীদুল ইসলাম (6); Humanities আবু সাঈদ (4), খাদিজা আক্তার (5). The
  Science students' 4th subjects are recorded: Higher Maths for rolls 1, 3 and 6, Biology for roll
  2 (who takes Higher Maths as compulsory).
- **ষষ্ঠ শ্রেণি ক** (3 students) and **আলিম ১ম বর্ষ ক** (2: one Science, one Humanities), no exams.

**Half-yearly exam 2026** (June, দশম শ্রেণি, GPA mode): published. Roll 1 GPA 5.00 (A+, capped with
the 4th subject); roll 2 4.18 (the 4th subject's bonus; 4.00 without it); roll 3 3.40, with Arabic
passed only on both papers together (25 + 45 of 200: D); roll 4 3.50 (Humanities); roll 5 0.00 (F:
Hadith CQ 15 of 70); roll 6 4.00, Higher Maths (the 4th subject) failed and changing nothing. The parts,
pass marks and grade bands are the template's defaults, to verify against a real Dakhil/Alim
marksheet. Only
`apps/web/e2e/aliya.spec.ts` signs in as the owner, and only `apps/web/e2e/diary.spec.ts` as the
teacher and Fatema's guardian (`01841000101`): the teacher posts homework to দশম শ্রেণি ক's general
note today, the guardian reads it.

## Donations (madrasa pack 2a, the madrasa's owner `01331000001` and accountant `01331000003`)

`nur-madrasa` has DONATIONS on ([donations.md](donations.md)): the usual funds যাকাত তহবিল (Z),
লিল্লাহ তহবিল (L), সাধারণ দান (G) and কুরবানির চামড়া (H, restricted); three donors (হাজী মোঃ আব্দুল
করিম `01731000201`, মোছাঃ রহিমা বেগম `01731000202`, আলহাজ্ব নুরুল ইসলাম without a phone); ten
donations over the last three weeks (two today, one voided as written into the wrong fund), a
zakat payment to the first student for books, a lillah payment to the boarding and a general →
lillah transfer. Balances: zakat ৳55,000, lillah ৳8,500, general ৳5,500, hides ৳18,000. Only
`apps/web/e2e/donations.spec.ts` signs in as the accountant.

## Accounts (build program item 3, the madrasa's owner `01331000001`)

`nur-madrasa` has ACCOUNTS on ([accounts.md](accounts.md)): the default chart, the books started
on the year's first day, the General fund (সাধারণ তহবিল) and a restricted যাকাত তহবিল. The opening
journal (the owner's): cash ৳25,000 and bank ৳1,50,000 in the General fund, payables ৳5,000, cash
৳40,000 in the zakat fund. Then, entered by the accountant `01331000003` (dates before the seed
day, never before the start): the annual mahfil's income ৳12,500 (receipt), the boarding's bazar
৳8,600 and an electricity bill ৳3,200 from the bank (payments), help ৳5,000 from zakat to a poor
student (payment), ৳10,000 cash to the bank (contra) and teachers' salaries owed ৳25,000
(journal). Money: General ৳1,75,700, zakat ৳35,000 before posting. The seed writes no fee or
donation into the books: 3b posts them (the madrasa's fee payments and donations, the zakat and
lillah payments and the transfer) at the first run, the first time the overview or a report is
opened (100 events at a time; the banner counts the rest and "Post now" posts them) or nightly.
The donation fund যাকাত তহবিল links to the books' যাকাত তহবিল (same name, both restricted); the
other donation funds get books funds of their own names. Only `apps/web/e2e/accounts.spec.ts`
enters vouchers by hand (a receipt and a payment) and posts a donation.

## Payroll (build program item 4, the madrasa's owner `01331000001`)

`nur-madrasa` has PAYROLL on ([payroll.md](payroll.md)) with no payroll data: setup starts empty
("create the usual components"). Only `apps/web/e2e/payroll.spec.ts` makes payroll data there
(the usual components, two employees `E2E-1` and `E2E-2` with structures from two months back,
last month's run approved).

## Boarding (madrasa pack 2b, the madrasa's owner `01331000001`)

`nur-madrasa` has FEES and BOARDING on ([boarding.md](boarding.md)). Dues start on the 1st of the
month two months before the seed day (never before the year). Rooms হুজরা ১ (6 seats, A-1 to A-6
taken) and হুজরা ২ (4 seats; B-1 taken by a boarder who joined five days before the seed day, so not
charged that month). A full-board plan (breakfast, lunch, dinner) with all seven boarders; the heads
সিট ভাড়া (seat rent, BOARDERS, ৳800) and খাবার খরচ (meals, MEAL_PLAN, ৳2,500), monthly, due on the
10th, for every class. The third student is a lillah boarder (FREE_FULL concession on both heads;
the madrasa's lillah payment to the boarding is in Donations). The six first boarders have their
dues for each month so far, generated by the fees planner. Only `apps/web/e2e/boarding.spec.ts`
uses the boarding pages (it gives তানভীর আহমদ a seat and ends it).

**The bazar ledger** (build program item 8, [boarding.md](boarding.md) → The bazar ledger): seven
entries, no memo photo. On the seed day: rice and oil ৳4,850 (bought and written by the accountant
আব্দুল হাই, মদিনা স্টোর) and a gas cylinder ৳1,450 (bKash, reference BK7XQ2M9, the cook). The day
before: fish and vegetables ৳2,360.50 and chicken ৳1,600, voided by the owner ("একই মেমো দুবার লেখা
হয়েছিল"). On the 1st: the cook's wage ৳8,000. On the 15th of the month before: rice and lentils
৳4,850 and a large pot ৳2,200. Every entry is recorded on the seed day. Only
`apps/web/e2e/bazar.spec.ts` uses the ledger's pages (the owner writes a fish entry with a memo
photo, voids it and prints the month; the accountant writes an expense of the month before and
voids it the same day).
