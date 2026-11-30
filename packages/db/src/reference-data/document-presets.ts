import type {
  DocumentFieldKey,
  DocumentFont,
  DocumentKind,
  DocumentOrientation,
  DocumentPage,
  FontWeight,
  ImageElement,
  Layout,
  LayoutElement,
  RectElement,
  Sheet,
  TextElement,
  TextSegment,
} from '@jantrik/shared';

// Global reference data (sprint 1 P8, docs/documents.md): Jantrik's ready document layouts. Data
// only, keyed by institute type (null = every type); seedTemplates() upserts them by key and
// deletes a preset whose key leaves this list. Labels that differ by type (Class or Course, Roll
// or ID) are `label.*` fields, so one preset serves every type. Every layout passes layoutSchema
// (document-presets.test.ts). Positions and sizes in 0.1 mm, font sizes in 0.1 pt.
//
// The TC and testimonial wordings are first drafts (decision P8-P): to be checked with the owner
// and one real school's papers before release. Each institute edits its own copy.

export interface DocumentPresetDef {
  key: string;
  /** institute_types.key, or null for every type. */
  instituteTypeKey: string | null;
  kind: DocumentKind;
  nameBn: string;
  nameEn: string;
  locale: 'bn' | 'en';
  page: DocumentPage;
  orientation: DocumentOrientation;
  sheet: Sheet | null;
  front: Layout;
  back: Layout | null;
  isDefault: boolean;
}

// ─────────────────────────────── builders ───────────────────────────────

const GREEN = '#155e4b';
const INK = '#111827';
const MUTED = '#374151';
const WHITE = '#ffffff';

type Box = [x: number, y: number, w: number, h: number];
const box = ([x, y, w, h]: Box) => ({ x, y, w, h, rotate: 0, opacity: 100, layer: 'normal' });

type Run = string | DocumentFieldKey;
/** Static text and fields: a string with a dot and no space is a field key. */
const runs = (parts: Run[]): TextSegment[] =>
  parts.map((p) => (/^[a-z]+\.[a-z0-9_]+$/.test(p) ? { f: p as DocumentFieldKey } : { s: p }));

interface TextOpts {
  font?: DocumentFont;
  size?: number;
  weight?: FontWeight;
  color?: string;
  align?: TextElement['align'];
  valign?: TextElement['valign'];
  lineHeight?: number;
  fit?: TextElement['fit'];
}

function text(id: string, at: Box, parts: Run[], o: TextOpts = {}): TextElement {
  return {
    id,
    type: 'text',
    ...box(at),
    content: runs(parts),
    font: o.font ?? 'body',
    size: o.size ?? 80,
    weight: o.weight ?? (o.font === 'display' ? 600 : 400),
    color: o.color ?? INK,
    align: o.align ?? 'start',
    valign: o.valign ?? 'middle',
    lineHeight: o.lineHeight ?? 120,
    fit: o.fit ?? 'shrink',
  } as TextElement;
}

function image(
  id: string,
  at: Box,
  source: ImageElement['source'],
  o: { fit?: ImageElement['fit']; border?: boolean; radius?: number } = {},
): ImageElement {
  return {
    id,
    type: 'image',
    ...box(at),
    source,
    fit: o.fit ?? 'contain',
    border: o.border ? { color: GREEN, width: 6 } : null,
    radius: o.radius ?? 0,
  } as ImageElement;
}

function rect(
  id: string,
  at: Box,
  o: { fill?: string | null; stroke?: string | null; strokeWidth?: number; radius?: number },
): RectElement {
  return {
    id,
    type: 'rect',
    ...box(at),
    fill: o.fill ?? null,
    stroke: o.stroke ?? null,
    strokeWidth: o.strokeWidth ?? 0,
    radius: o.radius ?? 0,
  } as RectElement;
}

const line = (id: string, at: Box, stroke = MUTED, width = 2): LayoutElement =>
  ({ id, type: 'line', ...box(at), stroke, strokeWidth: width, dash: 'solid' }) as LayoutElement;

const qr = (id: string, at: Box): LayoutElement =>
  ({ id, type: 'qr', ...box(at), showCode: false }) as LayoutElement;

const side = (
  elements: LayoutElement[],
  bands: Layout['bands'] = null,
  background: string | null = WHITE,
): Layout => ({
  v: 1,
  background,
  bands,
  elements,
});

const sheetOf = (cols: number, rows: number, cropMarks: boolean): Sheet => ({
  paper: 'A4',
  cols,
  rows,
  gapX: 0,
  gapY: 0,
  cropMarks,
  duplex: 'long',
});

/** The words of each language; fields are the same keys with their _bn or _en ending. */
const WORDS = {
  bn: {
    font: 'body' as DocumentFont,
    heading: 'display' as DocumentFont,
    headingWeight: 600 as FontWeight,
    idCard: ' পরিচয়পত্র',
    code: ' আইডি: ',
    blood: 'রক্তের গ্রুপ: ',
    valid: 'মেয়াদ: ',
    found: 'পাওয়া গেলে অনুগ্রহ করে ফেরত দিন',
    phone: 'ফোন: ',
    guardianPhone: 'অভিভাবকের ফোন: ',
    admitCard: 'প্রবেশপত্র',
    name: 'নাম: ',
    admitNote: 'পরীক্ষার হলে এই প্রবেশপত্র সঙ্গে আনতে হবে।',
    seat: 'আসন: ',
    candidateSign: 'পরীক্ষার্থীর স্বাক্ষর',
    eiin: 'ইআইআইএন: ',
    marksheet: 'ফলাফলপত্র',
    issued: 'প্রকাশের তারিখ: ',
  },
  en: {
    font: 'latin' as DocumentFont,
    heading: 'latin' as DocumentFont,
    headingWeight: 700 as FontWeight,
    idCard: ' ID Card',
    code: ' ID: ',
    blood: 'Blood group: ',
    valid: 'Valid until: ',
    found: 'If found, please return to',
    phone: 'Phone: ',
    guardianPhone: "Guardian's phone: ",
    admitCard: 'Admit Card',
    name: 'Name: ',
    admitNote: 'Bring this admit card to the examination hall.',
    seat: 'Seat: ',
    candidateSign: "Student's signature",
    eiin: 'EIIN: ',
    marksheet: 'Academic Transcript',
    issued: 'Date of issue: ',
  },
} as const;

type Lang = keyof typeof WORDS;
const f = (lang: Lang, base: string) => `${base}_${lang}` as DocumentFieldKey;

// ─────────────────────────────── ID cards ───────────────────────────────

/** The back of an ID card: who to return it to, the guardian's phone, the head's signature. */
function idCardBack(lang: Lang, portrait: boolean): Layout {
  const w = WORDS[lang];
  const t = (o: TextOpts = {}): TextOpts => ({ font: w.font, ...o });
  if (portrait) {
    return side([
      rect('band', [0, 0, 540, 110], { fill: GREEN }),
      text(
        'found',
        [20, 15, 500, 80],
        [w.found],
        t({
          font: w.heading,
          weight: w.headingWeight,
          size: 85,
          color: WHITE,
          align: 'center',
          fit: 'wrap',
        }),
      ),
      text(
        'inst',
        [20, 140, 500, 80],
        [f(lang, 'institute.name')],
        t({ weight: 700, size: 95, align: 'center' }),
      ),
      text(
        'addr',
        [20, 225, 500, 120],
        [f(lang, 'institute.address')],
        t({ size: 75, align: 'center', valign: 'top', fit: 'wrap' }),
      ),
      text(
        'phone',
        [20, 355, 500, 40],
        [w.phone, 'institute.phone'],
        t({ size: 75, align: 'center' }),
      ),
      text(
        'gphone',
        [20, 400, 500, 40],
        [w.guardianPhone, 'guardian.phone'],
        t({ size: 75, align: 'center' }),
      ),
      image('seal', [40, 520, 150, 150], 'institute.seal'),
      image('sign', [250, 560, 260, 100], 'institute.signature'),
      line('signline', [240, 668, 280, 2]),
      text(
        'head',
        [220, 676, 320, 40],
        [f(lang, 'institute.head_title')],
        t({ size: 70, align: 'center' }),
      ),
      text(
        'valid',
        [20, 760, 500, 40],
        [w.valid, 'document.valid_until'],
        t({ size: 72, align: 'center' }),
      ),
    ]);
  }
  return side([
    rect('band', [0, 0, 856, 90], { fill: GREEN }),
    text(
      'found',
      [30, 15, 796, 60],
      [w.found],
      t({ font: w.heading, weight: w.headingWeight, size: 90, color: WHITE, align: 'center' }),
    ),
    text(
      'inst',
      [30, 115, 796, 55],
      [f(lang, 'institute.name')],
      t({ weight: 700, size: 95, align: 'center' }),
    ),
    text(
      'addr',
      [30, 172, 796, 80],
      [f(lang, 'institute.address')],
      t({ size: 75, align: 'center', valign: 'top', fit: 'wrap' }),
    ),
    text(
      'phone',
      [30, 258, 796, 40],
      [w.phone, 'institute.phone'],
      t({ size: 75, align: 'center' }),
    ),
    text(
      'gphone',
      [30, 302, 796, 40],
      [w.guardianPhone, 'guardian.phone'],
      t({ size: 75, align: 'center' }),
    ),
    image('seal', [60, 360, 150, 150], 'institute.seal'),
    image('sign', [566, 360, 240, 96], 'institute.signature'),
    line('signline', [536, 462, 300, 2]),
    text(
      'head',
      [516, 470, 340, 40],
      [f(lang, 'institute.head_title')],
      t({ size: 70, align: 'center' }),
    ),
  ]);
}

/** The front: logo, institute, photo, name, class, section, roll, code, blood group, validity, QR. */
function idCardFront(lang: Lang, portrait: boolean): Layout {
  const w = WORDS[lang];
  const t = (o: TextOpts = {}): TextOpts => ({ font: w.font, ...o });
  const details = (x: number, y0: number, width: number, step: number, size: number) =>
    (
      [
        ['class', ['label.class_level', ': ', f(lang, 'enrolment.class')]],
        ['section', ['label.section', ': ', 'enrolment.section']],
        ['roll', ['label.roll', ': ', 'enrolment.roll']],
        ['code', ['label.student', w.code, 'student.code']],
        ['blood', [w.blood, 'student.blood_group']],
      ] as [string, Run[]][]
    ).map(([id, parts], i) => text(id, [x, y0 + i * step, width, step], parts, t({ size })));
  if (portrait) {
    return side([
      rect('band', [0, 0, 540, 190], { fill: GREEN }),
      image('logo', [220, 15, 100, 100], 'institute.logo'),
      text(
        'inst',
        [20, 120, 500, 60],
        [f(lang, 'institute.name')],
        t({ font: w.heading, weight: w.headingWeight, size: 95, color: WHITE, align: 'center' }),
      ),
      image('photo', [160, 215, 220, 270], 'student.photo', {
        fit: 'cover',
        border: true,
        radius: 10,
      }),
      text(
        'title',
        [20, 500, 500, 45],
        ['label.student', w.idCard],
        t({ font: w.heading, weight: w.headingWeight, size: 85, color: GREEN, align: 'center' }),
      ),
      text(
        'name',
        [20, 550, 500, 55],
        [f(lang, 'student.name')],
        t({ weight: 700, size: 100, align: 'center' }),
      ),
      ...details(30, 615, 330, 38, 72),
      text('valid', [30, 805, 330, 38], [w.valid, 'document.valid_until'], t({ size: 72 })),
      qr('qr', [370, 680, 160, 160]),
    ]);
  }
  return side([
    rect('band', [0, 0, 856, 130], { fill: GREEN }),
    image('logo', [30, 15, 100, 100], 'institute.logo'),
    text(
      'inst',
      [145, 15, 680, 60],
      [f(lang, 'institute.name')],
      t({ font: w.heading, weight: w.headingWeight, size: 110, color: WHITE }),
    ),
    text('addr', [145, 75, 680, 40], [f(lang, 'institute.address')], t({ size: 65, color: WHITE })),
    image('photo', [40, 160, 220, 270], 'student.photo', {
      fit: 'cover',
      border: true,
      radius: 10,
    }),
    text(
      'title',
      [290, 145, 400, 45],
      ['label.student', w.idCard],
      t({ font: w.heading, weight: w.headingWeight, size: 90, color: GREEN }),
    ),
    text('name', [290, 195, 540, 55], [f(lang, 'student.name')], t({ weight: 700, size: 100 })),
    ...details(290, 255, 380, 40, 75),
    text('valid', [290, 455, 380, 40], [w.valid, 'document.valid_until'], t({ size: 75 })),
    qr('qr', [680, 350, 160, 160]),
  ]);
}

function idCard(lang: Lang, portrait: boolean): DocumentPresetDef {
  const orientation = portrait ? 'PORTRAIT' : 'LANDSCAPE';
  return {
    key: `id-card-${portrait ? 'portrait' : 'landscape'}-${lang}`,
    instituteTypeKey: null,
    kind: 'ID_CARD',
    nameBn: portrait
      ? `পরিচয়পত্র, খাড়া (${lang === 'bn' ? 'বাংলা' : 'ইংরেজি'})`
      : `পরিচয়পত্র, আড়াআড়ি (${lang === 'bn' ? 'বাংলা' : 'ইংরেজি'})`,
    nameEn: `ID card, ${portrait ? 'portrait' : 'landscape'} (${lang === 'bn' ? 'Bangla' : 'English'})`,
    locale: lang,
    page: 'CR80',
    orientation,
    sheet: portrait ? sheetOf(3, 3, true) : sheetOf(2, 5, true),
    front: idCardFront(lang, portrait),
    back: idCardBack(lang, portrait),
    isDefault: !portrait,
  };
}

// ─────────────────────────────── admit card ───────────────────────────────

/**
 * Today's admit card as a layout (sprint 1 P9b, P9-V): two per A4 sheet; the institute, the exam,
 * the student and their class, the seat, the student's own routine (the `exam_routine` block),
 * the student's and the head's signature lines. Never registered: no serial, no QR (P9-F).
 */
function admitCard(lang: Lang): DocumentPresetDef {
  const w = WORDS[lang];
  const t = (o: TextOpts = {}): TextOpts => ({ font: w.font, ...o });
  const pair = (y: number, a: [string, Run[]], b: [string, Run[]]) => [
    text(a[0], [110, y, 840, 60], a[1], t({ size: 100 })),
    text(b[0], [980, y, 760, 60], b[1], t({ size: 100 })),
  ];
  return {
    key: `admit-card-${lang}`,
    instituteTypeKey: null,
    kind: 'ADMIT_CARD',
    nameBn: `প্রবেশপত্র (${lang === 'bn' ? 'বাংলা' : 'ইংরেজি'})`,
    nameEn: `Admit card (${lang === 'bn' ? 'Bangla' : 'English'})`,
    locale: lang,
    page: 'A5',
    orientation: 'LANDSCAPE',
    sheet: sheetOf(1, 2, false),
    front: side([
      rect('frame', [60, 60, 1980, 1360], { stroke: GREEN, strokeWidth: 6, radius: 20 }),
      image('logo', [110, 100, 180, 180], 'institute.logo'),
      text(
        'inst',
        [320, 90, 1440, 100],
        [f(lang, 'institute.name')],
        t({ font: w.heading, weight: w.headingWeight, size: 160, align: 'center' }),
      ),
      text(
        'addr',
        [320, 190, 1440, 55],
        [f(lang, 'institute.address')],
        t({ size: 90, align: 'center' }),
      ),
      text(
        'exam',
        [320, 250, 1440, 65],
        [f(lang, 'exam.name')],
        t({ weight: 600, size: 115, align: 'center' }),
      ),
      rect('pill', [850, 330, 400, 80], { fill: GREEN, radius: 40 }),
      text(
        'title',
        [850, 330, 400, 80],
        [w.admitCard],
        t({ font: w.heading, weight: w.headingWeight, size: 130, color: WHITE, align: 'center' }),
      ),
      image('photo', [1790, 100, 220, 270], 'student.photo', { fit: 'cover', border: true }),
      text(
        'name',
        [110, 420, 1630, 70],
        // The name in the card's language, else the other one (the old card's fallback).
        [w.name, 'student.name'],
        t({ weight: 600, size: 115 }),
      ),
      ...pair(
        500,
        ['class', ['label.class_level', ': ', f(lang, 'enrolment.class')]],
        ['section', ['label.section', ': ', 'enrolment.section']],
      ),
      ...pair(
        570,
        ['roll', ['label.roll', ': ', 'enrolment.roll']],
        ['code', ['label.student', w.code, 'student.code']],
      ),
      ...pair(
        640,
        ['group', ['label.study_group', ': ', f(lang, 'enrolment.group')]],
        ['year', ['label.academic_year', ': ', 'enrolment.year']],
      ),
      text('seat', [110, 710, 1630, 60], [w.seat, 'seat.place'], t({ size: 100 })),
      {
        id: 'routine',
        type: 'block',
        ...box([110, 790, 1880, 400]),
        block: 'exam_routine',
      } as LayoutElement,
      text('note', [110, 1200, 1300, 55], [w.admitNote], t({ size: 85, color: MUTED })),
      line('candline', [110, 1330, 420, 2]),
      text('cand', [110, 1338, 420, 50], [w.candidateSign], t({ size: 85, align: 'center' })),
      image('sign', [1640, 1215, 300, 110], 'institute.signature'),
      line('signline', [1600, 1330, 380, 2]),
      text(
        'head',
        [1600, 1338, 380, 50],
        [f(lang, 'institute.head_title')],
        t({ size: 85, align: 'center' }),
      ),
    ]),
    back: null,
    isDefault: lang === 'bn',
  };
}

// ─────────────────────────────── marksheet header and footer ───────────────────────────────

/** The report card's header and footer bands; the body between them is its own table (S29). */
function marksheet(lang: Lang): DocumentPresetDef {
  const w = WORDS[lang];
  const t = (o: TextOpts = {}): TextOpts => ({ font: w.font, ...o });
  return {
    key: `marksheet-header-${lang}`,
    instituteTypeKey: null,
    kind: 'MARKSHEET',
    nameBn: `ফলাফলপত্রের শিরোনাম ও পাদটীকা (${lang === 'bn' ? 'বাংলা' : 'ইংরেজি'})`,
    nameEn: `Marksheet header and footer (${lang === 'bn' ? 'Bangla' : 'English'})`,
    locale: lang,
    page: 'A4',
    orientation: 'PORTRAIT',
    sheet: null,
    front: side(
      [
        image('logo', [100, 80, 250, 250], 'institute.logo'),
        text(
          'inst',
          [380, 90, 1340, 130],
          [f(lang, 'institute.name')],
          t({ font: w.heading, weight: w.headingWeight, size: 200, align: 'center' }),
        ),
        text(
          'addr',
          [380, 220, 1340, 70],
          [f(lang, 'institute.address')],
          t({ size: 100, align: 'center' }),
        ),
        text(
          'eiin',
          [380, 290, 1340, 60],
          [w.eiin, 'institute.eiin'],
          t({ size: 95, align: 'center' }),
        ),
        qr('qr', [1780, 80, 220, 220]),
        text(
          'title',
          [600, 355, 900, 80],
          [w.marksheet],
          t({ font: w.heading, weight: w.headingWeight, size: 150, color: GREEN, align: 'center' }),
        ),
        line('top', [100, 444, 1900, 3], GREEN, 3),
        line('bottom', [100, 2630, 1900, 3], GREEN, 3),
        text('issued', [100, 2800, 800, 60], [w.issued, 'document.issue_date'], t({ size: 95 })),
        image('sign', [1600, 2660, 300, 120], 'institute.signature'),
        line('signline', [1550, 2790, 400, 2]),
        text(
          'head',
          [1550, 2798, 400, 60],
          [f(lang, 'institute.head_title')],
          t({ size: 95, align: 'center' }),
        ),
        text(
          'headname',
          [1550, 2858, 400, 55],
          [f(lang, 'institute.head_name')],
          t({ size: 90, align: 'center' }),
        ),
      ],
      { header: 450, footer: 350 },
    ),
    back: null,
    isDefault: lang === 'bn',
  };
}

// ─────────────────────────────── TC and testimonial (drafts, P8-P) ───────────────────────────────

/** A leaving paper on A4: the institute's heading, the title, the body paragraphs, the signature. */
function leavingPaper(lang: Lang, title: string, paragraphs: Run[][]): Layout {
  const w = WORDS[lang];
  const t = (o: TextOpts = {}): TextOpts => ({ font: w.font, ...o });
  const date = lang === 'bn' ? 'তারিখ: ' : 'Date: ';
  const serial = lang === 'bn' ? 'ক্রমিক নং: ' : 'Serial no.: ';
  // Each paragraph's box from its length: its static text and about 25 characters a field, at
  // about 70 (Bangla) or 85 (Latin) characters a line of 13 pt, 9 mm a line.
  const perLine = lang === 'bn' ? 70 : 85;
  const body: LayoutElement[] = [];
  let y = 850;
  paragraphs.forEach((parts, i) => {
    const chars = runs(parts).reduce((n, r) => n + ('s' in r ? r.s.length : 25), 0);
    const h = Math.ceil(chars / perLine) * 90 + 60;
    body.push(
      text(
        `p${i + 1}`,
        [150, y, 1800, h],
        parts,
        t({ size: 130, lineHeight: 180, align: 'justify', valign: 'top', fit: 'wrap' }),
      ),
    );
    y += h + 40;
  });
  return side([
    rect('frame', [80, 80, 1940, 2810], { stroke: GREEN, strokeWidth: 8 }),
    image('logo', [150, 150, 250, 250], 'institute.logo'),
    qr('qr', [1700, 150, 250, 250]),
    text(
      'inst',
      [430, 160, 1240, 130],
      [f(lang, 'institute.name')],
      t({ font: w.heading, weight: w.headingWeight, size: 200, align: 'center' }),
    ),
    text(
      'addr',
      [430, 290, 1240, 70],
      [f(lang, 'institute.address')],
      t({ size: 100, align: 'center' }),
    ),
    text(
      'eiin',
      [430, 360, 1240, 60],
      [w.eiin, 'institute.eiin'],
      t({ size: 95, align: 'center' }),
    ),
    text(
      'title',
      [600, 480, 900, 120],
      [title],
      t({ font: w.heading, weight: w.headingWeight, size: 220, color: GREEN, align: 'center' }),
    ),
    line('underline', [800, 610, 500, 3], GREEN, 3),
    text('serial', [150, 680, 900, 60], [serial, 'document.serial'], t({ size: 110 })),
    text(
      'date',
      [1150, 680, 800, 60],
      [date, 'document.issue_date'],
      t({ size: 110, align: 'end' }),
    ),
    text(
      'duplicate',
      [1150, 750, 800, 60],
      ['document.duplicate_mark'],
      t({ size: 110, weight: 700, color: '#b91c1c', align: 'end' }),
    ),
    ...body,
    image('seal', [200, 2480, 220, 220], 'institute.seal'),
    image('sign', [1550, 2480, 300, 120], 'institute.signature'),
    line('signline', [1500, 2610, 400, 2]),
    text(
      'head',
      [1500, 2620, 400, 60],
      [f(lang, 'institute.head_title')],
      t({ size: 110, align: 'center' }),
    ),
    text(
      'headname',
      [1400, 2685, 600, 60],
      [f(lang, 'institute.head_name')],
      t({ size: 100, align: 'center' }),
    ),
    text(
      'instfoot',
      [1400, 2750, 600, 60],
      [f(lang, 'institute.name')],
      t({ size: 90, align: 'center' }),
    ),
  ]);
}

const TC_BN: Run[][] = [
  [
    'এই মর্মে প্রত্যয়ন করা যাচ্ছে যে, ',
    'student.name_bn',
    ', পিতা: ',
    'student.father_name_bn',
    ', মাতা: ',
    'student.mother_name_bn',
    ', স্থায়ী ঠিকানা: ',
    'student.permanent_address',
    ', এই প্রতিষ্ঠানে ',
    'tc.last_class',
    ' (',
    'label.roll',
    ': ',
    'enrolment.roll',
    ') পর্যন্ত নিয়মিত শিক্ষার্থী ছিল। প্রতিষ্ঠানের নথি অনুযায়ী তার জন্ম তারিখ ',
    'student.date_of_birth',
    ' এবং জন্ম নিবন্ধন নম্বর ',
    'student.birth_registration_no',
    '।',
  ],
  [
    'প্রতিষ্ঠান ত্যাগের তারিখ: ',
    'tc.left_on',
    '। ত্যাগের কারণ: ',
    'tc.leave_reason',
    '। ',
    'tc.dues_note',
    'অভিভাবকের আবেদনে তাকে এই ছাড়পত্র দেওয়া হলো।',
  ],
  [
    'আমার জানামতে সে রাষ্ট্র ও শৃঙ্খলাবিরোধী কোনো কাজে জড়িত ছিল না। আমি তার সর্বাঙ্গীণ মঙ্গল কামনা করি।',
  ],
];

const TESTIMONIAL_BN: Run[][] = [
  [
    'এই মর্মে প্রত্যয়ন করা যাচ্ছে যে, ',
    'student.name_bn',
    ', পিতা: ',
    'student.father_name_bn',
    ', মাতা: ',
    'student.mother_name_bn',
    ', স্থায়ী ঠিকানা: ',
    'student.permanent_address',
    ', এই প্রতিষ্ঠানে ',
    'enrolment.class_bn',
    ' পর্যন্ত নিয়মিত শিক্ষার্থী ছিল। প্রতিষ্ঠানের নথি অনুযায়ী তার জন্ম তারিখ ',
    'student.date_of_birth',
    '।',
  ],
  [
    'সে ',
    'board.year',
    ' সালে অনুষ্ঠিত ',
    'board.exam',
    ' পরীক্ষায় ',
    'board.board',
    ' বোর্ড থেকে অংশ নিয়ে ',
    'board.result',
    ' পেয়েছে।',
  ],
  [
    'আমার জানামতে সে চরিত্রবান এবং রাষ্ট্র ও সমাজবিরোধী কোনো কাজে জড়িত ছিল না। আমি তার উজ্জ্বল ভবিষ্যৎ কামনা করি।',
  ],
];

const TC_EN: Run[][] = [
  [
    'This is to certify that ',
    'student.name_en',
    ', ',
    'student.child_relation_en',
    ' of ',
    'student.father_name_en',
    ' and ',
    'student.mother_name_en',
    ', of ',
    'student.permanent_address',
    ', was a regular student of this institution in ',
    'tc.last_class',
    ' (',
    'label.roll',
    ': ',
    'enrolment.roll',
    '). According to our records, the date of birth is ',
    'student.date_of_birth',
    ' and the birth registration number is ',
    'student.birth_registration_no',
    '.',
  ],
  [
    'Date of leaving: ',
    'tc.left_on',
    '. Reason for leaving: ',
    'tc.leave_reason',
    '. ',
    'tc.dues_note',
    "This certificate is issued at the guardian's request.",
  ],
  [
    'To the best of my knowledge, the student took no part in any activity against the state or discipline. I wish the student every success.',
  ],
];

const TESTIMONIAL_EN: Run[][] = [
  [
    'This is to certify that ',
    'student.name_en',
    ', ',
    'student.child_relation_en',
    ' of ',
    'student.father_name_en',
    ' and ',
    'student.mother_name_en',
    ', of ',
    'student.permanent_address',
    ', was a regular student of this institution in ',
    'enrolment.class_en',
    '. According to our records, the date of birth is ',
    'student.date_of_birth',
    '.',
  ],
  [
    'The student passed the ',
    'board.exam',
    ' examination held in ',
    'board.year',
    ' under the ',
    'board.board',
    ' board with ',
    'board.result',
    '.',
  ],
  [
    'To the best of my knowledge, the student bears a good moral character and took no part in any activity against the state or society. I wish the student a bright future.',
  ],
];

function leaving(
  lang: Lang,
  kind: 'TC' | 'TESTIMONIAL',
  instituteTypeKey: string,
): DocumentPresetDef {
  const tc = kind === 'TC';
  const title =
    lang === 'bn' ? (tc ? 'ছাড়পত্র' : 'প্রশংসাপত্র') : tc ? 'Transfer Certificate' : 'Testimonial';
  const paragraphs = lang === 'bn' ? (tc ? TC_BN : TESTIMONIAL_BN) : tc ? TC_EN : TESTIMONIAL_EN;
  return {
    key: `${tc ? 'tc' : 'testimonial'}-${lang}`,
    instituteTypeKey,
    kind,
    nameBn: tc ? 'ছাড়পত্র (খসড়া)' : 'প্রশংসাপত্র (খসড়া)',
    nameEn: tc ? 'Transfer certificate (draft)' : 'Testimonial (draft)',
    locale: lang,
    page: 'A4',
    orientation: 'PORTRAIT',
    sheet: null,
    front: leavingPaper(lang, title, paragraphs),
    back: null,
    isDefault: true,
  };
}

/**
 * Every preset, in the order they are offered. Every type gets the ID cards, admit cards and
 * marksheet bands; the schools their own language's TC and testimonial. Coaching centres get no
 * TC or testimonial (they do not issue them) but may start a blank one. Madrasa presets (Sprint 2,
 * M1) are new rows here, keyed by their own types.
 */
export const DOCUMENT_PRESETS: DocumentPresetDef[] = [
  idCard('bn', false),
  idCard('en', false),
  idCard('bn', true),
  idCard('en', true),
  admitCard('bn'),
  admitCard('en'),
  marksheet('bn'),
  marksheet('en'),
  leaving('bn', 'TC', 'NCTB_SCHOOL_BN'),
  leaving('bn', 'TESTIMONIAL', 'NCTB_SCHOOL_BN'),
  leaving('en', 'TC', 'NCTB_SCHOOL_EN'),
  leaving('en', 'TESTIMONIAL', 'NCTB_SCHOOL_EN'),
];
