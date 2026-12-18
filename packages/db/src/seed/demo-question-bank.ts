import { toBanglaDigits } from '@jantrik/shared';
import type { Prisma } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';

const bn = (n: number) => toBanglaDigits(String(n));

/**
 * Shapla's class 6 Maths question bank (phase 2 item 2b): three chapters, 32 MCQs (one with
 * statements) and 8 NCTB creative questions of 10 marks, written by Nasrin. Enough for a paper of
 * the annual exam (MCQ 30, CQ "any 7" of 8 for 70), which the walkthrough and
 * `apps/web/e2e/question-papers.spec.ts` build, lock and print.
 */
export async function seedShaplaQuestionBank(
  tx: TenantTx,
  ctx: { tenantId: string; teacherId: string; subjectId: string },
): Promise<void> {
  const { tenantId, teacherId, subjectId } = ctx;
  // No name holds another's words: question-bank.spec.ts finds its own chapter "স্বাভাবিক সংখ্যা"
  // by its text.
  const names = ['ভগ্নাংশ', 'অনুপাত ও শতকরা', 'বীজগাণিতিক রাশি'];
  const chapters: { id: string }[] = [];
  for (const [sortOrder, name] of names.entries()) {
    chapters.push(
      await tx.questionChapter.create({
        data: { tenantId, subjectId, name, sortOrder },
        select: { id: true },
      }),
    );
  }
  const who = { tenantId, subjectId, createdById: teacherId, updatedById: teacherId };
  const mcqs: Prisma.QuestionCreateManyInput[] = Array.from({ length: 32 }, (_, i) => {
    const a = 12 + i * 3;
    const b = 7 + i;
    const right = a + b;
    // The right sum at a place that moves from question to question, the others near it.
    const answer = i % 4;
    const options = [right - 2, right - 1, right + 1, right + 2];
    options.splice(answer, 0, right);
    options.length = 4;
    return {
      ...who,
      chapterId: chapters[i % 3]!.id,
      kind: 'MCQ',
      language: 'bn',
      stem: `${bn(a)} ও ${bn(b)}-এর যোগফল কত?`,
      options: options.map(bn),
      answer,
      difficulty: (['EASY', 'MEDIUM', 'HARD'] as const)[i % 3],
    };
  });
  // A multiple-completion MCQ: its statements stay in order in every set.
  mcqs[0] = {
    ...mcqs[0]!,
    stem: 'মৌলিক সংখ্যা সম্পর্কে নিচের তথ্যগুলো লক্ষ করো:',
    statements: ['২ একমাত্র জোড় মৌলিক সংখ্যা', '১ একটি মৌলিক সংখ্যা', '৯৭ একটি মৌলিক সংখ্যা'],
    options: ['i ও ii', 'i ও iii', 'ii ও iii', 'i, ii ও iii'],
    answer: 1,
  };
  await tx.question.createMany({ data: mcqs });
  await tx.question.createMany({
    data: Array.from({ length: 8 }, (_, i): Prisma.QuestionCreateManyInput => ({
      ...who,
      chapterId: chapters[i % 3]!.id,
      kind: 'CQ',
      language: 'bn',
      stem: `একটি আয়তাকার বাগানের দৈর্ঘ্য ${bn(20 + i * 2)} মিটার এবং প্রস্থ ${bn(12 + i)} মিটার।`,
      cqTemplate: 'FOUR_LEVELS',
      parts: [
        { text: 'আয়তক্ষেত্রের সংজ্ঞা দাও।', marks: 1 },
        { text: 'বাগানটির পরিসীমা নির্ণয়ের নিয়ম ব্যাখ্যা করো।', marks: 2 },
        { text: 'বাগানটির ক্ষেত্রফল নির্ণয় করো।', marks: 3 },
        {
          text: `বাগানের চারপাশে ${bn(2)} মিটার চওড়া রাস্তা থাকলে রাস্তার ক্ষেত্রফল নির্ণয় করো।`,
          marks: 4,
        },
      ],
      difficulty: 'MEDIUM',
    })),
  });
}
