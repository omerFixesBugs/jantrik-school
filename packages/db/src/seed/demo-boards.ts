import type { TenantTx } from '../tenancy/context.js';
import type { DemoContext } from './demo-common.js';

/**
 * Befaq's marhalas in the demo madrasa (BR-3), each with the jamaat whose students usually sit
 * it. (verify the names and the classes with a Qawmi madrasa)
 */
const BEFAQ_MARHALAS = [
  {
    nameBn: 'তাকমীল (দাওরায়ে হাদীস)',
    nameEn: 'Takmil (Dawrah-e-Hadith)',
    nameAr: 'مرحلة التكميل',
    classCode: 'DAWRAH',
  },
  { nameBn: 'ফযীলত', nameEn: 'Fazilat', nameAr: 'مرحلة الفضيلة', classCode: 'MISHKAT' },
  {
    nameBn: 'সানাবিয়া উলইয়া',
    nameEn: 'Sanabiya Ulya',
    nameAr: 'المرحلة الثانوية العليا',
    classCode: 'SHARHE_BEKAYA',
  },
  {
    nameBn: 'মুতাওয়াসসিতা',
    nameEn: 'Mutawassita',
    nameAr: 'المرحلة المتوسطة',
    classCode: 'HIDAYATUN_NAHU',
  },
  {
    nameBn: 'ইবতিদাইয়্যাহ',
    nameEn: 'Ibtidaiyyah',
    nameAr: 'المرحلة الابتدائية',
    classCode: 'CLASS_5',
  },
  {
    nameBn: 'হিফযুল কুরআন',
    nameEn: 'Hifzul Quran',
    nameAr: 'تحفيظ القرآن الكريم',
    classCode: 'HIFZ',
  },
];

/**
 * The demo madrasa's board registration (build program item 7, docs/plans/board-registration.md):
 * Befaq with its names, address and six marhalas, ready for the office to add the Ilhaq number
 * and this year's exam year. No exam year, list or candidate: board-registration.spec sets those
 * up itself. (verify the address with Befaq)
 */
export async function seedMadrasaBoards(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ boards: number; marhalas: number }> {
  const classes = await tx.classLevel.findMany({
    where: { code: { in: BEFAQ_MARHALAS.map((m) => m.classCode) } },
    select: { id: true, code: true },
  });
  const classId = (code: string) => {
    const found = classes.find((c) => c.code === code);
    if (!found) throw new Error(`Demo seed: the madrasa has no class ${code}`);
    return found.id;
  };
  const board = await tx.examBoard.create({
    data: {
      tenantId: ctx.tenantId,
      nameBn: 'বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ',
      nameEn: 'Befaqul Madarisil Arabia Bangladesh',
      nameAr: 'وفاق المدارس العربية بنغلاديش',
      shortName: 'বেফাক',
      addressBn: 'কাজলা, যাত্রাবাড়ী, ঢাকা-১২৩৬',
      addressEn: 'Kajla, Jatrabari, Dhaka-1236',
      addressAr: 'كاجلا، جاترابارى، داكا',
      sortOrder: 1,
    },
    select: { id: true },
  });
  await tx.examBoardMarhala.createMany({
    data: BEFAQ_MARHALAS.map((m, i) => ({
      tenantId: ctx.tenantId,
      boardId: board.id,
      nameBn: m.nameBn,
      nameEn: m.nameEn,
      nameAr: m.nameAr,
      classLevelId: classId(m.classCode),
      sortOrder: i + 1,
    })),
  });
  return { boards: 1, marhalas: BEFAQ_MARHALAS.length };
}
