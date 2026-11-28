import {
  DOCUMENT_LABEL_KEYS,
  todayIn,
  type DocumentCommon,
  type DocumentLabelKey,
  type DocumentPerson,
} from '@jantrik/shared';

// A sample student for the preset cards' previews (sprint 1 P8): plain words in both languages,
// the institute's own name and labels, no photo. The print page uses real data from the API.

const FALLBACK: Record<DocumentLabelKey, { bn: string; en: string }> = {
  class_level: { bn: 'শ্রেণি', en: 'Class' },
  section: { bn: 'শাখা', en: 'Section' },
  roll: { bn: 'রোল', en: 'Roll' },
  student: { bn: 'শিক্ষার্থী', en: 'Student' },
  study_group: { bn: 'বিভাগ', en: 'Group' },
  academic_year: { bn: 'শিক্ষাবর্ষ', en: 'Academic year' },
  shift: { bn: 'শিফট', en: 'Shift' },
};

export function sampleCommon(
  instituteName: string,
  labels: Record<string, { bn: string; en: string }> | undefined,
): DocumentCommon {
  const today = todayIn('Asia/Dhaka');
  const year = today.slice(0, 4);
  const picked = Object.fromEntries(
    DOCUMENT_LABEL_KEYS.map((k) => [k, labels?.[k] ?? FALLBACK[k]]),
  ) as DocumentCommon['labels'];
  return {
    institute: {
      nameBn: instituteName,
      nameEn: instituteName,
      shortName: null,
      addressBn: 'প্রতিষ্ঠানের ঠিকানা',
      addressEn: 'Institute address',
      phone: '+8801700000000',
      email: null,
      website: null,
      eiin: '100000',
      headTitleBn: 'প্রধান শিক্ষক',
      headTitleEn: 'Head of institute',
      headNameBn: null,
      headNameEn: null,
      establishedYear: null,
    },
    labels: picked,
    document: {
      issueDate: today,
      validUntil: `${year}-12-31`,
      serial: null,
      verifyCode: null,
      duplicateMark: null,
    },
    images: { logo: null, signature: null, seal: null },
  };
}

export function samplePerson(): DocumentPerson {
  return {
    student: {
      id: '00000000-0000-4000-8000-000000000000',
      code: 'STU-2026-0001',
      nameBn: 'নমুনা শিক্ষার্থী',
      nameEn: 'Sample Student',
      fatherNameBn: 'বাবার নাম',
      fatherNameEn: "Father's name",
      motherNameBn: 'মায়ের নাম',
      motherNameEn: "Mother's name",
      dateOfBirth: '2014-01-01',
      bloodGroup: 'B_POSITIVE',
      gender: null,
      religion: null,
      birthRegistrationNo: null,
      presentAddress: null,
      permanentAddress: null,
    },
    enrolment: {
      year: todayIn('Asia/Dhaka').slice(0, 4),
      classBn: 'ষষ্ঠ শ্রেণি',
      classEn: 'Class 6',
      section: 'ক',
      groupBn: null,
      groupEn: null,
      shiftBn: null,
      shiftEn: null,
      roll: 1,
    },
    guardian: { phone: '+8801700000001' },
    photo: null,
  };
}
