# Madrasas (the madrasa pack)

Phase 1 of the madrasa pack (the owner's brief of 29 Nov 2026; plan:
[plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md); decisions MP-1 to MP-30
in [decisions-pending.md](decisions-pending.md)). PR 1a, described here: the Qawmi institute type,
jamaats and kitabs with Arabic names, and Befaq-style results. The Hifz tracker (1b) and Hijri dates
(1c) follow in their own PRs.

**Everything Befaq-specific below is a default to verify against a real Befaq marksheet**: jamaat
names and order, kitab lists, full and pass marks, the division bands and the fail rule. The same
holds for the departments and their jamaats (build program item 1, below): their names, the
Nurani and Nazera jamaats and their subjects are defaults to verify with a Qawmi madrasa. They are
data: each institute edits its own copy, and nothing in the code knows the word "Qawmi" (a code
scan, `packages/db/test/institute-type-scan.test.ts`, fails if an institute-type key appears in
the API or the web app).

## The QAWMI type (template data)

In [`templates.ts`](../packages/db/src/reference-data/templates.ts); provisioning copies it into
each new madrasa like any other type.

- **Labels:** class_level জামাত / Jamaat, subject কিতাব / Kitab, student শিক্ষার্থী / Student (not
  ছাত্র, which is male-only), department বিভাগ / Department, study_group গ্রুপ / Group (not বিভাগ,
  which names the departments here: QS-13), the rest as schools. Theme MADRASA, Bangla, daily
  attendance, the Hijri date shown, and new academic years proposed by the Hijri calendar
  ([calendar.md](calendar.md) → The Hijri academic year).
- **Departments** (build program item 1, below), in order, each with its jamaats:

  | Department (code)       | Arabic                  | Its jamaats (codes)                                                    |
  | ----------------------- | ----------------------- | ---------------------------------------------------------------------- |
  | নূরানী / মক্তব (NURANI) | القسم النوراني          | নূরানী শিশু, নূরানী ১ম, নূরানী ২য় (NURANI_SHISHU, NURANI_1, NURANI_2) |
  | নাযেরা (NAZERA)         | قسم الناظرة             | নাযেরা জামাত (NAZERA)                                                  |
  | হিফযুল কুরআন (HIFZ)     | قسم تحفيظ القرآن الكريم | হিফয জামাত (HIFZ, `tracks_hifz`: its sections are the Hifz halaqas)    |
  | কিতাব (KITAB)           | قسم الكتب               | প্রথম–পঞ্চম শ্রেণি, then মীযান … দাওরায়ে হাদীস                        |

- **Classes and their kitabs** (each kitab WRITTEN 100, pass 33; Quran, Hifz, Tajweed, the
  Nurani and Nazera reading, and duas and masail ORAL 100):

  | Jamaat (code)                    | Arabic                   | Usual marhala (verify) | Kitabs (examples)                                            |
  | -------------------------------- | ------------------------ | ---------------------- | ------------------------------------------------------------ |
  | নূরানী শিশু (NURANI_SHISHU)      | النوراني - الروضة        | Nurani / Maktab        | Nurani Qaida, Duas and Masail, Bangla, English, Maths        |
  | নূরানী ১ম (NURANI_1)             | النوراني - السنة الأولى  | Nurani / Maktab        | Ampara, Duas and Masail, Bangla, English, Maths              |
  | নূরানী ২য় (NURANI_2)            | النوراني - السنة الثانية | Nurani / Maktab        | Quran Sharif, Diniyat, Bangla, English, Maths                |
  | নাযেরা জামাত (NAZERA)            | جماعة الناظرة            | Nazera                 | Nazera, Tajweed, Diniyat                                     |
  | হিফয জামাত (HIFZ)                | جماعة التحفيظ            | the Hifz department    | Hifz, Tajweed                                                |
  | প্রথম–পঞ্চম শ্রেণি (CLASS_1–5)   | الصف الأول …             | Ibtidaiyyah            | Quran, Diniyat, Urdu (from class 3), Bangla, English, Maths  |
  | মীযান (MIZAN)                    | الميزان                  | Mutawassitah           | Mizanus Sarf, Munsha'ib, Panj Ganj, Urdu, Farsi …            |
  | নাহবেমীর (NAHBEMIR)              | نحو مير                  | Mutawassitah           | Nahv-e-Mir, Ilmus Sigah, Rawdatul Adab, Mala Budda Minhu …   |
  | হেদায়াতুন্নাহু (HIDAYATUN_NAHU) | هداية النحو              | Mutawassitah           | Hidayatun Nahu, Al-Quduri, Nurul Izah, Mirqat …              |
  | কাফিয়া (KAFIYA)                 | الكافية                  | Sanaviya Ammah         | Al-Kafiya, Usul al-Shashi, Sharh al-Tahzib, Kanz al-Daqaiq … |
  | শরহে বেকায়া (SHARHE_BEKAYA)     | شرح الوقاية              | Sanaviya Ulya          | Sharh al-Wiqaya, Nur al-Anwar, Sharh al-Jami …               |
  | জালালাইন (JALALAIN)              | الجلالين                 | Fazilat                | Tafsir al-Jalalayn, Al-Hidaya (1–2), Mukhtasar al-Ma'ani …   |
  | মেশকাত (MISHKAT)                 | المشكاة                  | Fazilat                | Mishkat al-Masabih, Al-Hidaya (3–4), Sharh al-Aqa'id …       |
  | দাওরায়ে হাদীস (DAWRAH)          | دورة الحديث              | Takmil                 | Bukhari (two), Muslim, Tirmidhi, Abu Dawud, Nasa'i …         |

  The marhala is not stored on the classes (MP-4). Since build program item 7 each board has its
  own marhalas, each linked to the jamaat that usually sits it (BR-3, Exams → বোর্ড নিবন্ধন,
  [exams.md](exams.md) → Board registration).

- **Grading:** the scheme `QAWMI_DIVISION`, default result mode DIVISION:

  | Letter (key)  | বাংলা            | العربية | Percent | Point (order only) |
  | ------------- | ---------------- | ------- | ------- | ------------------ |
  | Mumtaz        | মুমতায           | ممتاز   | 80–100  | 4                  |
  | Jayyid Jiddan | জায়্যিদ জিদ্দান | جيد جدا | 65–79   | 3                  |
  | Jayyid        | জায়্যিদ         | جيد     | 50–64   | 2                  |
  | Maqbul        | মাকবুল           | مقبول   | 33–49   | 1                  |
  | Rasib (fail)  | রাসিব            | راسب    | 0–32    | 0                  |

  How DIVISION results are computed: [exams.md](exams.md) → Results.

## Departments

Build program item 1 (the owner: "Hifz, Nazera, Nurani/Maktab and Kitab as departments/jamats
(real classes), the Hifz tracker attached to the Hifz jamat"; a Qawmi teacher had said that
"Hifz" shown in place of the class was wrong). Plan:
[plans/qawmi-structure.md](plans/qawmi-structure.md); decisions QS-1 to QS-17 in
[decisions-pending.md](decisions-pending.md).

- **Generic:** `departments` is a tenant table any institute can use (a school may group its
  classes into primary and secondary levels: the word there is স্তর / Level, since বিভাগ is the
  study group's). A class level has at most one (`class_levels.department_id`, optional). No code
  knows "Qawmi": the QAWMI template carries the four departments and the word বিভাগ, and
  provisioning copies them like the classes ([database.md](database.md) → Departments).
- **Setup:** setup → departments (the tab carries the institute's word): add, edit (with an
  Arabic name), deactivate, and delete only while no class is in it (409 otherwise; deactivate
  instead). The class dialog picks the department (active ones, and the class's own even when it
  was deactivated since); the class list is grouped under the departments, in their order, once a
  class has one, with the classes without one last. OWNER and ADMIN write; the staff roles read
  (`GET /setup/departments`), guardians and students do not.
- **Promotion** (QS-17, [promotion.md](promotion.md) → Departments): the new-year wizard's default
  next class stays within the class's department (class 5 → Mizan); at a department's last class
  (Nurani 2nd, the Nazera and Hifz jamaats) the students stay until the office picks where each
  goes; Dawrah, the last class of all, graduates as before.
- **Students:** the list takes a department filter (`?dept=`, the API's `departmentId`), shown
  when the institute has departments; it narrows the classes offered.
- **Hifz:** the Hifz tracker follows `tracks_hifz` on a class level, as before
  ([hifz.md](hifz.md)); in the template it is the Hifz department's jamaat (হিফয জামাত), whose
  sections are the halaqas. The department is never shown in the class's place.
- **What the Hifz audit found and changed** (every screen that shows a Hifz halaqa or class): the
  Hifz screens (the halaqa picker, the day's header, the overview, the student's report) and the
  attendance and setup lists show the class's own name, then the section, from the data, so the
  word "Hifz" appeared in the class's place only because the template named the class
  হিফযুল কুরআন. Fixed in the data: the department is now হিফযুল কুরআন and its jamaat
  হিফয জামাত. Two texts fixed: the Hifz page's "no halaqa" hint said "makes a class a Hifz class"
  with a fixed শ্রেণি and শাখা, and the class dialog's Hifz switch a fixed শাখা; both now use the
  institute's own words for class and section. The nav's "হিফয" names the module and stays.
- **Existing institutes are not migrated** (no production institutes yet): only institutes
  provisioned after this change get the departments. A local database needs a reseed
  (`pnpm db:seed`, the owner's call) to show them in the demo madrasa.

## Arabic names

`name_ar` (optional) on class levels and subjects, and on their templates; `name_ar` (and
`name_bn`, `name_en`) on grade bands. At most 120 characters (bands 40), at least one Arabic letter (the letters of the Arabic
blocks: not digits, punctuation, tatweel or the Arabic letter mark), and no control, format (bidi
marks and controls, zero-width characters, the byte order mark) or line or paragraph separator
character: the API (`nameArSchema`, checked before trimming) and the database CHECKs (the same
letter ranges) refuse the rest. Display only: never a code, never searched, never sent to the public
admission form. The web shows it in its own element (`<ArabicName>`: `lang="ar" dir="rtl"`, Noto
Naskh Arabic, loaded only when Arabic text appears) beside the Bangla name in setup and on report
cards.

## Board registration (build program item 7)

Befaq registration (and any other board's) is under Exams → বোর্ড নিবন্ধন: the board with the
madrasa's Ilhaq number, its marhalas, the exam year in Hijri and Gregorian, each marhala's markaz
and fees (information only), candidates registered from a jamaat with their Arabic names, and the
printed forms and candidate list ([exams.md](exams.md) → Board registration,
[plans/board-registration.md](plans/board-registration.md)). The demo madrasa has Befaq with six
marhalas ([demo-accounts.md](demo-accounts.md)).

## Aliya madrasas

The `ALIYA` type (BMEB: Ibtedayi, Dakhil and Alim, GPA results as NCTB, Arabic names on the
classes and the Islamic subjects) is in [aliya.md](aliya.md) (day run 30 Nov 2026).

## Not yet (phase 1)

Hafizia and Nurani types (MP-1; Aliya came later, above), the `teacher` label (উস্তাদ, MP-3), the
marhala table (MP-4), board registration, donations and boarding (the sprint plan's M4–M6).
