import { EXPORT_DAYS, EXPORT_LINK_SECONDS, toBanglaDigits } from '@jantrik/shared';
import { FILE_STORE_TABLE, type ExportInstitute, type ManifestFile } from './export-writer.js';

// The export's README.md, in Bangla and English (docs/exit.md → Format, decision X-D): what each
// file is, its columns, what is not included and why, when and for which institute it was made.

const CLASS_TEXT: Record<string, { bn: string; en: string }> = {
  INSTITUTE: { bn: 'প্রতিষ্ঠানের তথ্য', en: 'institute data' },
  WORKING: { bn: 'কাজের তথ্য (কাউন্টার ইত্যাদি)', en: 'working data (counters and the like)' },
  JANTRIK_ACCOUNTS: { bn: 'জন্ত্রিকের বিল ও পেমেন্ট', en: 'Jantrik’s invoices and payments' },
};

export function exportReadme(input: {
  institute: ExportInstitute;
  exportId: string;
  createdAt: Date;
  requestedBy: 'OWNER' | 'PLATFORM';
  files: ManifestFile[];
  excluded: { table: string; column: string; reason: string }[];
}): string {
  const { institute, createdAt } = input;
  const tables = input.files.filter((f) => f.kind === 'table');
  const people = input.files.filter((f) => f.kind === 'people');
  const files = input.files.filter((f) => f.kind === 'file');
  const fileDirs = new Map<string, number>();
  for (const f of files) {
    const dir = f.path.split('/').slice(0, 2).join('/');
    fileDirs.set(dir, (fileDirs.get(dir) ?? 0) + 1);
  }
  const when = createdAt.toISOString();
  const lines: string[] = [];
  const add = (...l: string[]) => lines.push(...l);

  add(
    `# ${institute.name} — Jantrik export / জন্ত্রিক এক্সপোর্ট`,
    '',
    `- Institute / প্রতিষ্ঠান: ${institute.name} (\`${institute.slug}\`)`,
    `- Made / তৈরি: ${when} (UTC); time zone of the local columns / স্থানীয় সময়ের কলাম: ${institute.timezone}`,
    `- Export / এক্সপোর্ট: \`${input.exportId}\` — ${
      input.requestedBy === 'OWNER'
        ? 'asked for by the owner / মালিকের অনুরোধে'
        : 'started by Jantrik on the owner’s written request / মালিকের লিখিত অনুরোধে জন্ত্রিক শুরু করেছে'
    }`,
    '',
    '## বাংলা',
    '',
    'এই ফাইলে জন্ত্রিকে আপনার প্রতিষ্ঠানের রাখা সব তথ্য আছে, একই মুহূর্তের অবস্থা অনুযায়ী।',
    '',
    '- `data/<table>.csv`: প্রতিটি টেবিলের একটি CSV (UTF-8, Excel-এ বাংলা ঠিক দেখায়)। প্রতিটি সারির `id` রাখা আছে, তাই অন্য টেবিলের সাথে মেলানো যায় (যেমন `student_id`)।',
    '- টাকা পয়সায় (`…_paisa`) এবং টাকায় (`…_taka`)। সময় UTC-তে (`…Z`) এবং প্রতিষ্ঠানের স্থানীয় সময়ে (`…_local`)। তারিখ YYYY-MM-DD।',
    '- `people/`: সহজ তালিকা — শিক্ষার্থী (অভিভাবক ও শ্রেণিসহ), কর্মী, অভিভাবক।',
    '- `files/`: ছবি, লোগো, স্বাক্ষর, সিল, ভর্তির আবেদনের ছবি।',
    '- `manifest.json`: প্রতিটি ফাইলের সারির সংখ্যা ও SHA-256, ফাইলটি অক্ষত কিনা মিলিয়ে দেখার জন্য।',
    "- যে লেখা =, +, -, @ দিয়ে শুরু এবং সংখ্যা বা ফোন নম্বর নয়, তার আগে একটি `'` যোগ করা হয়েছে, যাতে স্প্রেডশিট সেটিকে সূত্র হিসেবে না চালায়।",
    '- যা নেই: পাসওয়ার্ড, লগইন কোড ও সেশন, পেমেন্ট গেটওয়ের গোপন তথ্য, জন্ত্রিকের নিজস্ব চাবি। নিচের তালিকায় কারণসহ।',
    `- এক্সপোর্টটি তৈরি হওয়ার পর ${toBanglaDigits(String(EXPORT_DAYS))} দিন ডাউনলোড করা যায়; তারপর ফাইলটি জন্ত্রিক থেকে মুছে যায়। প্রতিটি ডাউনলোডের লিংক ${toBanglaDigits(String(EXPORT_LINK_SECONDS / 60))} মিনিট থাকে এবং একবারই কাজ করে। ফাইলটি নিরাপদ জায়গায় রাখুন: এতে শিক্ষার্থী ও অভিভাবকদের ব্যক্তিগত তথ্য আছে।`,
    '',
    '## English',
    '',
    'This file holds everything Jantrik keeps for your institute, as of one moment.',
    '',
    '- `data/<table>.csv`: one CSV per table (UTF-8 with a BOM, so Excel shows Bangla). Every row keeps its `id`, so rows can be joined (e.g. on `student_id`).',
    '- Money in paisa (`…_paisa`) and in taka (`…_taka`). Times in UTC (`…Z`) and in the institute’s local time (`…_local`). Dates as YYYY-MM-DD. Lists (arrays) as JSON.',
    '- `people/`: friendlier lists: students (with guardians and class), staff, guardians. Deleted students are only in `data/students.csv`.',
    '- `files/`: photos, logo, signature, seal, document artwork, admission applicants’ photos (`files/<kind>/<id>.<ext>`; the id is the row in `data/' +
      FILE_STORE_TABLE +
      '.csv` or the application in `data/admission_applications.csv`).',
    '- `manifest.json`: every file’s row count and SHA-256, to check nothing changed.',
    "- A text that starts with =, +, -, @ and is not a number or a phone number has a `'` in front, so a spreadsheet does not run it as a formula.",
    '- Not included: passwords, sign-in codes and sessions, the payment gateway’s secrets, Jantrik’s own keys. The list below gives the reasons. People’s global accounts (their login name and email) are not part of an institute’s data: staff, guardians and students are here as the institute recorded them.',
    `- The export can be downloaded for ${EXPORT_DAYS} days after it is ready, then Jantrik deletes the file. Each download link lasts ${EXPORT_LINK_SECONDS / 60} minutes and works once. Keep it somewhere safe: it holds students’ and guardians’ personal data.`,
    '',
    '## Files / ফাইল',
    '',
    '| File | Rows | Kind | Columns |',
    '| --- | ---: | --- | --- |',
  );
  for (const f of tables) {
    const cls = CLASS_TEXT[f.class ?? ''] ?? { bn: f.class ?? '', en: f.class ?? '' };
    add(
      `| \`${f.path}\` | ${f.rows ?? 0} | ${cls.en} / ${cls.bn} | ${(f.columns ?? []).join(', ')} |`,
    );
  }
  for (const f of people) {
    add(`| \`${f.path}\` | ${f.rows ?? 0} | people / তালিকা | ${(f.columns ?? []).join(', ')} |`);
  }
  for (const [dir, count] of [...fileDirs.entries()].sort()) {
    add(`| \`${dir}/\` | ${count} files | files / ফাইল | |`);
  }
  add('', '## Not included / যা নেই', '');
  for (const e of input.excluded) add(`- \`${e.table}.${e.column}\`: ${e.reason}`);
  add(
    '- `users`, `sessions`, `refresh_tokens`: people’s own accounts and sign-ins, shared with other institutes / ব্যক্তির নিজস্ব অ্যাকাউন্ট ও লগইন',
    '- Jantrik’s own tables (platform admins, templates, keys) / জন্ত্রিকের নিজস্ব টেবিল',
    '',
  );
  return lines.join('\n');
}
