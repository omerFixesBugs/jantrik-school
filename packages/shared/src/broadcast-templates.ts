// No zod here: the web imports these.
import { wallClockToUtc } from './dates.js';
import { formatDate, formatMonth, formatTime } from './format.js';

// Ready texts for the commonest notices and SMS (workload item 5, docs/notices.md → Templates):
// a holiday, an exam's start, the month's fees and a guardians' meeting. Picking one asks only for
// its blanks and fills the notice form or the SMS composer, where the text stays editable; an SMS
// still goes through the usual preview (recipients, segments, cost, today's cap) and quiet hours.
// Built in, not stored: the texts are a starting point, never sent as they are.

export const BROADCAST_TEMPLATE_KEYS = ['holiday', 'exam', 'fee-due', 'meeting'] as const;
export type BroadcastTemplateKey = (typeof BROADCAST_TEMPLATE_KEYS)[number];

/** The language of the filled text (an SMS in English fits 160 characters, in Bangla 70). */
export type TemplateLanguage = 'bn' | 'en';

export type TemplateBlank =
  'from' | 'to' | 'reason' | 'exam' | 'month' | 'lastDay' | 'time' | 'topic';

export interface TemplateBlankSpec {
  blank: TemplateBlank;
  /** date: YYYY-MM-DD; month: YYYY-MM; time: HH:MM; text: free, at most 60 characters. */
  kind: 'date' | 'month' | 'time' | 'text';
  required: boolean;
}

/** Each template's blanks, in the order the form asks for them. */
export const TEMPLATE_BLANKS: Record<BroadcastTemplateKey, readonly TemplateBlankSpec[]> = {
  holiday: [
    { blank: 'from', kind: 'date', required: true },
    { blank: 'to', kind: 'date', required: false },
    { blank: 'reason', kind: 'text', required: false },
  ],
  exam: [
    { blank: 'exam', kind: 'text', required: true },
    { blank: 'from', kind: 'date', required: true },
  ],
  'fee-due': [
    { blank: 'month', kind: 'month', required: true },
    { blank: 'lastDay', kind: 'date', required: true },
  ],
  meeting: [
    { blank: 'from', kind: 'date', required: true },
    { blank: 'time', kind: 'time', required: true },
    { blank: 'topic', kind: 'text', required: false },
  ],
};

export const TEMPLATE_TEXT_MAX = 60;

export type TemplateValues = Partial<Record<TemplateBlank, string>>;

/** A filled template: the notice's title and the text (the SMS adds the institute's name). */
export interface FilledTemplate {
  title: string;
  body: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether a blank's value is usable (empty is fine for an optional one). */
export function templateBlankOk(spec: TemplateBlankSpec, value: string | undefined): boolean {
  const v = (value ?? '').trim();
  if (!v) return !spec.required;
  switch (spec.kind) {
    case 'date':
      return DATE.test(v);
    case 'month':
      return MONTH.test(v);
    case 'time':
      return TIME.test(v);
    case 'text':
      return v.length <= TEMPLATE_TEXT_MAX;
  }
}

/**
 * The template filled in `lang`, or null while a blank is missing or malformed (or the holiday
 * ends before it starts). Dates in words with the language's digits; the reason, exam and topic as
 * typed (spaces folded).
 */
export function fillTemplate(
  key: BroadcastTemplateKey,
  lang: TemplateLanguage,
  values: TemplateValues,
): FilledTemplate | null {
  const specs = TEMPLATE_BLANKS[key];
  if (!specs.every((s) => templateBlankOk(s, values[s.blank]))) return null;
  const v = (blank: TemplateBlank) => (values[blank] ?? '').replace(/\s+/g, ' ').trim();
  const day = (blank: TemplateBlank) => formatDate(`${v(blank)}T06:00:00Z`, lang, 'long');
  const bn = lang === 'bn';

  switch (key) {
    case 'holiday': {
      const to = v('to') && v('to') !== v('from') ? v('to') : '';
      if (to && to < v('from')) return null;
      const reason = v('reason');
      if (bn) {
        const when = to ? `${day('from')} থেকে ${day('to')} পর্যন্ত` : `${day('from')}`;
        return {
          title: reason ? `${reason} উপলক্ষে ছুটি` : 'ছুটির নোটিশ',
          body: `${reason ? `${reason} উপলক্ষে ` : ''}${when} প্রতিষ্ঠান বন্ধ থাকবে।`,
        };
      }
      const when = to ? `from ${day('from')} to ${day('to')}` : `on ${day('from')}`;
      return {
        title: reason ? `Holiday: ${reason}` : 'Holiday notice',
        body: `The institute will be closed ${when}${reason ? ` for ${reason}` : ''}.`,
      };
    }
    case 'exam':
      return bn
        ? {
            title: `${v('exam')} শুরু ${day('from')}`,
            body: `${v('exam')} শুরু হবে ${day('from')}। রুটিন নোটিশ বোর্ডে দেওয়া আছে।`,
          }
        : {
            title: `${v('exam')} starts ${day('from')}`,
            body: `${v('exam')} starts on ${day('from')}. The routine is on the notice board.`,
          };
    case 'fee-due': {
      const month = formatMonth(v('month'), lang);
      return bn
        ? {
            title: `${month} মাসের বেতন`,
            body: `${month} মাসের বেতন ${day('lastDay')} তারিখের মধ্যে পরিশোধ করুন।`,
          }
        : {
            title: `Fees for ${month}`,
            body: `Please pay the fees for ${month} by ${day('lastDay')}.`,
          };
    }
    case 'meeting': {
      const at = formatTime(wallClockToUtc(`${v('from')} ${v('time')}:00`, 'Asia/Dhaka'), lang);
      const topic = v('topic');
      return bn
        ? {
            title: 'অভিভাবক সভা',
            body: `${day('from')} ${at}-এ অভিভাবক সভা${topic ? `, বিষয়: ${topic}` : ''}। উপস্থিত থাকার অনুরোধ রইল।`,
          }
        : {
            title: "Guardians' meeting",
            body: `Guardians' meeting on ${day('from')} at ${at}${topic ? ` about ${topic}` : ''}. Please attend.`,
          };
    }
  }
}
