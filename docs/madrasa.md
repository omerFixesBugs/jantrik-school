# Madrasas (the madrasa pack)

Phase 1 of the madrasa pack (the owner's brief of 29 Nov 2026; plan:
[plans/sprint-2-madrasa-phase-1.md](plans/sprint-2-madrasa-phase-1.md); decisions MP-1 to MP-30
in [decisions-pending.md](decisions-pending.md)). PR 1a, described here: the Qawmi institute type,
jamaats and kitabs with Arabic names, and Befaq-style results. The Hifz tracker (1b) and Hijri dates
(1c) follow in their own PRs.

**Everything Befaq-specific below is a default to verify against a real Befaq marksheet**: jamaat
names and order, kitab lists, full and pass marks, the division bands and the fail rule. They are
data: each institute edits its own copy, and nothing in the code knows the word "Qawmi" (a code
scan, `packages/db/test/institute-type-scan.test.ts`, fails if an institute-type key appears in
the API or the web app).

## The QAWMI type (template data)

In [`templates.ts`](../packages/db/src/reference-data/templates.ts); provisioning copies it into
each new madrasa like any other type.

- **Labels:** class_level জামাত / Jamaat, subject কিতাব / Kitab, student শিক্ষার্থী / Student (not
  ছাত্র, which is male-only), the rest as schools. Theme MADRASA, Bangla, daily attendance.
- **Classes and their kitabs** (each kitab WRITTEN 100, pass 33; Quran, Hifz and Tajweed ORAL 100):

  | Jamaat (code)                    | Arabic            | Usual marhala (verify) | Kitabs (examples)                                            |
  | -------------------------------- | ----------------- | ---------------------- | ------------------------------------------------------------ |
  | প্রথম–পঞ্চম শ্রেণি (CLASS_1–5)   | الصف الأول …      | Ibtidaiyyah            | Quran, Diniyat, Urdu (from class 3), Bangla, English, Maths  |
  | হিফযুল কুরআন (HIFZ)              | حفظ القرآن الكريم | the Hifz department    | Hifz, Tajweed                                                |
  | মীযান (MIZAN)                    | الميزان           | Mutawassitah           | Mizanus Sarf, Munsha'ib, Panj Ganj, Urdu, Farsi …            |
  | নাহবেমীর (NAHBEMIR)              | نحو مير           | Mutawassitah           | Nahv-e-Mir, Ilmus Sigah, Rawdatul Adab, Mala Budda Minhu …   |
  | হেদায়াতুন্নাহু (HIDAYATUN_NAHU) | هداية النحو       | Mutawassitah           | Hidayatun Nahu, Al-Quduri, Nurul Izah, Mirqat …              |
  | কাফিয়া (KAFIYA)                 | الكافية           | Sanaviya Ammah         | Al-Kafiya, Usul al-Shashi, Sharh al-Tahzib, Kanz al-Daqaiq … |
  | শরহে বেকায়া (SHARHE_BEKAYA)     | شرح الوقاية       | Sanaviya Ulya          | Sharh al-Wiqaya, Nur al-Anwar, Sharh al-Jami …               |
  | জালালাইন (JALALAIN)              | الجلالين          | Fazilat                | Tafsir al-Jalalayn, Al-Hidaya (1–2), Mukhtasar al-Ma'ani …   |
  | মেশকাত (MISHKAT)                 | المشكاة           | Fazilat                | Mishkat al-Masabih, Al-Hidaya (3–4), Sharh al-Aqa'id …       |
  | দাওরায়ে হাদীস (DAWRAH)          | دورة الحديث       | Takmil                 | Bukhari (two), Muslim, Tirmidhi, Abu Dawud, Nasa'i …         |

  The marhala is not stored yet (MP-4): a class-level group table waits for board registration.

- **Grading:** the scheme `QAWMI_DIVISION`, default result mode DIVISION:

  | Letter (key)  | বাংলা            | العربية | Percent | Point (order only) |
  | ------------- | ---------------- | ------- | ------- | ------------------ |
  | Mumtaz        | মুমতায           | ممتاز   | 80–100  | 4                  |
  | Jayyid Jiddan | জায়্যিদ জিদ্দান | جيد جدا | 65–79   | 3                  |
  | Jayyid        | জায়্যিদ         | جيد     | 50–64   | 2                  |
  | Maqbul        | মাকবুল           | مقبول   | 33–49   | 1                  |
  | Rasib (fail)  | রাসিব            | راسب    | 0–32    | 0                  |

  How DIVISION results are computed: [exams.md](exams.md) → Results.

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

## Aliya madrasas

The `ALIYA` type (BMEB: Ibtedayi, Dakhil and Alim, GPA results as NCTB, Arabic names on the
classes and the Islamic subjects) is in [aliya.md](aliya.md) (day run 30 Nov 2026).

## Not yet (phase 1)

Hafizia and Nurani types (MP-1; Aliya came later, above), the `teacher` label (উস্তাদ, MP-3), the
marhala table (MP-4), board registration, donations and boarding (the sprint plan's M4–M6).
