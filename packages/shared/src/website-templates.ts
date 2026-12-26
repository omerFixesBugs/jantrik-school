// The website's templates as data (P2-8c.5): two layouts, each with the pages and blocks a new site
// starts with, in Bangla and English. Words that differ by institute (class or course, student…)
// are tokens filled from the institute's labels (tenant_labels, else its type's), never chosen by
// institute type. A page is made from its template on the first read; a page nobody has edited
// follows a template change (P2-8c.16).

import type { LabelKey } from './setup-values.js';
import {
  WEBSITE_PAGE_KINDS,
  type BiText,
  type WebsiteBlock,
  type WebsitePageKind,
  type WebsitePersonGroup,
  type WebsiteTemplate,
} from './website.js';

/** The label tokens a starter text may hold, and the word used when the institute has none. */
export const WEBSITE_TEMPLATE_TOKENS = {
  class_level: { bn: 'শ্রেণি', en: 'Class' },
  section: { bn: 'শাখা', en: 'Section' },
  student: { bn: 'শিক্ষার্থী', en: 'Student' },
} as const satisfies Partial<Record<LabelKey, BiText>>;
export type WebsiteTemplateToken = keyof typeof WEBSITE_TEMPLATE_TOKENS;

/** A starter page. */
export interface WebsiteStarterPage {
  kind: WebsitePageKind;
  title: BiText;
  blocks: WebsiteBlock[];
  inMenu: boolean;
  sortOrder: number;
}

const t = (bn: string, en: string): BiText => ({ bn, en });

const heading = (bn: string, en: string): WebsiteBlock => ({ type: 'heading', text: t(bn, en) });
const text = (bn: string, en: string): WebsiteBlock => ({ type: 'text', text: t(bn, en) });
const list = (...items: BiText[]): WebsiteBlock => ({ type: 'list', items });
const people = (group: WebsitePersonGroup | null): WebsiteBlock => ({ type: 'people', group });

/** The people page's groups, each under its heading (phase 2a). */
const PEOPLE_GROUPS: WebsiteBlock[] = [
  heading('শিক্ষকবৃন্দ', 'Teachers'),
  people('TEACHER'),
  heading('কর্মকর্তা ও কর্মচারী', 'Officers and staff'),
  people('STAFF'),
  heading('পরিচালনা কমিটি', 'Managing committee'),
  people('COMMITTEE'),
];

const TITLES: Record<WebsitePageKind, BiText> = {
  HOME: t('প্রচ্ছদ', 'Home'),
  ABOUT: t('আমাদের কথা', 'About us'),
  PEOPLE: t('শিক্ষক ও কর্মচারী', 'Teachers and staff'),
  ADMISSION: t('ভর্তি', 'Admission'),
  NOTICES: t('নোটিশ', 'Notices'),
  GALLERY: t('ছবি', 'Gallery'),
  CONTACT: t('যোগাযোগ', 'Contact'),
};

const ADMISSION_PAPERS = list(
  t('জন্ম নিবন্ধন সনদের কপি', 'A copy of the birth registration certificate'),
  t('সদ্য তোলা দুই কপি ছবি', 'Two recent photographs'),
  t(
    'আগের প্রতিষ্ঠানের ছাড়পত্র (প্রযোজ্য হলে)',
    'The transfer certificate from the previous institute (if any)',
  ),
);

/** CLASSIC: a band with the logo and name, the menu under it, one column of content. */
const CLASSIC: Record<WebsitePageKind, WebsiteBlock[]> = {
  HOME: [
    heading('স্বাগতম', 'Welcome'),
    text(
      'আমাদের প্রতিষ্ঠানের ওয়েবসাইটে আপনাকে স্বাগতম। এখানে প্রতিষ্ঠানের পরিচিতি, নোটিশ, ভর্তির তথ্য, ছবি ও যোগাযোগের ঠিকানা পাবেন।',
      'Welcome to our website. Here you will find who we are, our notices, admission, pictures and how to reach us.',
    ),
    heading('সাম্প্রতিক নোটিশ', 'Latest notices'),
    { type: 'posts', count: 5 },
    heading('ছবিতে আমাদের প্রতিষ্ঠান', 'Our institute in pictures'),
    { type: 'gallery', album: null, count: 6 },
  ],
  ABOUT: [
    heading('পরিচিতি', 'Who we are'),
    text(
      'আমাদের প্রতিষ্ঠান মানসম্মত শিক্ষা ও নিয়মিত পাঠদানে কাজ করে; প্রত্যেক {student} এখানে যত্ন পায়। এই লেখাটি বদলে প্রতিষ্ঠানের ইতিহাস ও লক্ষ্য লিখুন।',
      'Our institute works for good teaching and regular classes; every {student} is cared for here. Replace this text with the institute’s history and aims.',
    ),
    heading('আমাদের বৈশিষ্ট্য', 'What we offer'),
    list(
      t('অভিজ্ঞ ও যত্নশীল শিক্ষক', 'Experienced and caring teachers'),
      t('নিয়মিত পরীক্ষা ও মূল্যায়ন', 'Regular tests and assessment'),
      t('অভিভাবকদের সঙ্গে নিয়মিত যোগাযোগ', 'Regular contact with guardians'),
    ),
  ],
  PEOPLE: [
    text(
      'প্রত্যেক {student} যেন এগিয়ে যায়, সেজন্য পাশে আছেন আমাদের শিক্ষক ও কর্মীরা। এই লেখাটি বদলে নিন; নাম, পদবি ও ছবি ওয়েবসাইটের “শিক্ষক ও কর্মচারী” অংশ থেকে যোগ করুন।',
      'Our teachers and staff stand beside every {student}. Replace this text; add names, designations and photos under the website’s “Teachers and staff”.',
    ),
    ...PEOPLE_GROUPS,
  ],
  ADMISSION: [
    text(
      'ভর্তির তথ্য ({class_level} অনুযায়ী আসন), প্রয়োজনীয় কাগজপত্র ও তারিখ এখানে লিখুন। আবেদন খোলা থাকলে নিচের বোতাম থেকে অনলাইনে আবেদন করা যাবে।',
      'Write the admission details for each {class_level}, the papers needed and the dates here. While applications are open, apply online with the button below.',
    ),
    heading('যা যা লাগবে', 'What to bring'),
    ADMISSION_PAPERS,
  ],
  NOTICES: [{ type: 'posts', count: 50 }],
  GALLERY: [{ type: 'gallery', album: null, count: 300 }],
  CONTACT: [
    { type: 'contact' },
    text(
      'যেকোনো প্রয়োজনে অফিস সময়ে যোগাযোগ করুন।',
      'Contact the office during office hours for anything you need.',
    ),
  ],
};

/** MODERN: a compact bar with the menu, a coloured welcome band, cards for notices and pictures. */
const MODERN: Record<WebsitePageKind, WebsiteBlock[]> = {
  HOME: [
    heading('শেখার আনন্দময় পরিবেশ', 'A joyful place to learn'),
    text(
      'যত্ন নিয়ে শেখাই, যেন প্রত্যেক {student} এগিয়ে যায়। নোটিশ, ভর্তি ও যোগাযোগের সব তথ্য এক জায়গায়।',
      'We teach with care, so that every {student} moves ahead. Notices, admission and how to reach us, all in one place.',
    ),
    { type: 'posts', count: 3 },
    { type: 'gallery', album: null, count: 8 },
    { type: 'contact' },
  ],
  ABOUT: [
    text(
      'আমাদের প্রতিষ্ঠানের গল্প, লক্ষ্য ও অর্জন এখানে লিখুন।',
      'Write the story of our institute, its aims and achievements here.',
    ),
    heading('কেন আমরা', 'Why us'),
    list(
      t('ছোট {section}, প্রত্যেকের দিকে নজর', 'Small {section} sizes, attention for everyone'),
      t('নিয়মিত পরীক্ষা ও ফলাফল', 'Regular tests and results'),
      t('নিরাপদ ও পরিচ্ছন্ন ক্যাম্পাস', 'A safe and clean campus'),
    ),
  ],
  PEOPLE: [
    heading('আমাদের মানুষেরা', 'Our people'),
    text(
      'যাঁদের যত্নে প্রত্যেক {student} এগিয়ে যায়।',
      'The people who help every {student} move ahead.',
    ),
    ...PEOPLE_GROUPS,
  ],
  ADMISSION: [
    heading('ভর্তির তথ্য', 'Admission details'),
    text(
      'আসন ({class_level} অনুযায়ী), পরীক্ষার তারিখ ও কী কী লাগবে, এখানে লিখুন।',
      'Write the seats in each {class_level}, the test dates and what to bring here.',
    ),
    ADMISSION_PAPERS,
  ],
  NOTICES: [{ type: 'posts', count: 50 }],
  GALLERY: [{ type: 'gallery', album: null, count: 300 }],
  CONTACT: [{ type: 'contact' }],
};

const STARTERS: Record<WebsiteTemplate, Record<WebsitePageKind, WebsiteBlock[]>> = {
  CLASSIC,
  MODERN,
};

/**
 * A label inside English text reads in lower case ("each class"), as the app's `labelInText`;
 * words in capitals (HSC) stay.
 */
const inText = (value: string): string =>
  value.replace(/\b([A-Z])([a-z]+)\b/g, (_, a: string, b: string) => a.toLowerCase() + b);

/** Fills `{token}`s with the institute's words (else the defaults). Unknown tokens stay. */
export function fillWebsiteTokens(
  value: string,
  lang: 'bn' | 'en',
  labels: Partial<Record<LabelKey, BiText>>,
): string {
  return value.replace(/\{([a-z_]+)\}/g, (whole, key: string) => {
    if (!(key in WEBSITE_TEMPLATE_TOKENS)) return whole;
    const token = key as WebsiteTemplateToken;
    const word = labels[token]?.[lang]?.trim() || WEBSITE_TEMPLATE_TOKENS[token][lang];
    return lang === 'en' ? inText(word) : word;
  });
}

const fillText = (v: BiText, labels: Partial<Record<LabelKey, BiText>>): BiText => ({
  bn: fillWebsiteTokens(v.bn, 'bn', labels),
  en: fillWebsiteTokens(v.en, 'en', labels),
});

function fillBlock(block: WebsiteBlock, labels: Partial<Record<LabelKey, BiText>>): WebsiteBlock {
  switch (block.type) {
    case 'heading':
    case 'text':
      return { ...block, text: fillText(block.text, labels) };
    case 'list':
      return { ...block, items: block.items.map((i) => fillText(i, labels)) };
    case 'link':
      return { ...block, label: fillText(block.label, labels) };
    default:
      return block;
  }
}

/** The pages a site starts with, in menu order, the tokens filled (P2-8c.5). */
export function websiteStarterPages(
  template: WebsiteTemplate,
  labels: Partial<Record<LabelKey, BiText>> = {},
): WebsiteStarterPage[] {
  return WEBSITE_PAGE_KINDS.map((kind, i) => ({
    kind,
    title: TITLES[kind],
    blocks: STARTERS[template][kind].map((b) => fillBlock(b, labels)),
    inMenu: true,
    sortOrder: i,
  }));
}
