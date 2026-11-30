import { Inject, Injectable } from '@nestjs/common';
import type { DocumentKind } from '@jantrik/db';
import {
  DOCUMENT_LABEL_KEYS,
  dateFromDb,
  documentDataFor,
  fieldAllowed,
  todayAt,
  type DocumentCommon,
  type DocumentData,
  type DocumentImageRef,
  type DocumentLabelKey,
  type DocumentPerson,
  type DocumentStudent,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { InstituteProfileService } from '../institute/institute-profile.module.js';
import { Db } from '../tenancy/db.service.js';

/** Words for a label an institute has no row for (every type copies its own at provisioning). */
const LABEL_FALLBACK: Record<DocumentLabelKey, { bn: string; en: string }> = {
  class_level: { bn: 'শ্রেণি', en: 'Class' },
  section: { bn: 'শাখা', en: 'Section' },
  roll: { bn: 'রোল', en: 'Roll' },
  student: { bn: 'শিক্ষার্থী', en: 'Student' },
  study_group: { bn: 'বিভাগ', en: 'Group' },
  academic_year: { bn: 'শিক্ষাবর্ষ', en: 'Academic year' },
  shift: { bn: 'শিফট', en: 'Shift' },
};

/** A student field and the document field that shows it: left out when the kind may not (P8-M). */
const PERSONAL_FIELDS = {
  dateOfBirth: 'student.date_of_birth',
  bloodGroup: 'student.blood_group',
  gender: 'student.gender',
  religion: 'student.religion',
  birthRegistrationNo: 'student.birth_registration_no',
  presentAddress: 'student.present_address',
  permanentAddress: 'student.permanent_address',
} as const satisfies Partial<Record<keyof DocumentStudent, string>>;

const studentSelect = {
  id: true,
  studentCode: true,
  nameBn: true,
  nameEn: true,
  fatherNameBn: true,
  fatherNameEn: true,
  motherNameBn: true,
  motherNameEn: true,
  dateOfBirth: true,
  bloodGroup: true,
  gender: true,
  religion: true,
  birthRegistrationNo: true,
  presentAddress: true,
  permanentAddress: true,
  photoFileId: true,
} as const;

/**
 * The values documents print (sprint 1 P8, docs/documents.md), from CORE rows in the request
 * transaction: the institute profile (InstituteProfileService), its labels, today and the current
 * year's end, and per student the record, this year's enrolment, the primary guardian's phone and
 * the photo's id and hash. Each student carries only the fields the kind may show (P8-M): an ID
 * card never gets the birth registration number or the addresses. Deactivated students are
 * absent (404 for one); leavers are not (P9's transfer certificate needs them).
 */
@Injectable()
export class DocumentDataService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly profile: InstituteProfileService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  private async currentYear() {
    return this.db.tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { id: true, name: true, endDate: true },
    });
  }

  /** Stored images' ids and hashes by file id (a print fetches and caches images by these). */
  async refs(ids: (string | null | undefined)[]): Promise<Map<string, DocumentImageRef>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    const metas = await this.files.metaMany(wanted);
    return new Map(metas.map((m) => [m.id, { fileId: m.id, sha256: m.sha256 }]));
  }

  /** What every student of a print shares. */
  async common(): Promise<DocumentCommon> {
    const tenant = await this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.context.requireTenantId() },
      select: { timezone: true },
    });
    const profile = await this.profile.get();
    const year = await this.currentYear();
    const labelRows = await this.db.tx.tenantLabel.findMany({
      where: { key: { in: [...DOCUMENT_LABEL_KEYS] } },
      select: { key: true, valueBn: true, valueEn: true },
    });
    const labels = { ...LABEL_FALLBACK };
    for (const l of labelRows) {
      labels[l.key as DocumentLabelKey] = { bn: l.valueBn, en: l.valueEn };
    }
    const images = await this.refs([profile.logo?.id, profile.signature?.id, profile.seal?.id]);
    const ref = (id: string | undefined) => (id ? (images.get(id) ?? null) : null);
    // The registered name stands in for a profile not filled in yet, in either language.
    const registered = profile.registeredName;
    return {
      institute: {
        nameBn: profile.nameBn ?? (profile.nameEn ? null : registered),
        nameEn: profile.nameEn ?? (profile.nameBn ? null : registered),
        shortName: profile.shortName,
        addressBn: profile.addressBn,
        addressEn: profile.addressEn,
        phone: profile.phone,
        email: profile.email,
        website: profile.website,
        eiin: profile.eiin,
        headTitleBn: profile.headTitleBn,
        headTitleEn: profile.headTitleEn,
        headNameBn: profile.headNameBn,
        headNameEn: profile.headNameEn,
        establishedYear: profile.establishedYear,
      },
      labels,
      document: {
        issueDate: todayAt(tenant.timezone, this.clock.now()),
        validUntil: year ? dateFromDb(year.endDate) : null,
        serial: null,
        verifyCode: null,
        duplicateMark: null,
      },
      images: {
        logo: ref(profile.logo?.id),
        signature: ref(profile.signature?.id),
        seal: ref(profile.seal?.id),
      },
    };
  }

  /**
   * What an exam paper's header and footer print (sprint 1 P9b: admit cards, report cards and
   * marksheets): the profile's fields, the labels, today and the images. The head's signature and
   * the seal only with `withSignatures` (OWNER/ADMIN, decision F1): a teacher's or a guardian's
   * answer never carries their ids, as their own routes are OWNER/ADMIN only.
   */
  async commonFor(withSignatures: boolean): Promise<DocumentCommon> {
    const common = await this.common();
    return withSignatures
      ? common
      : { ...common, images: { ...common.images, signature: null, seal: null } };
  }

  /**
   * The students (of this institute, not deactivated) in the order of `ids`; ids it does not have
   * are left out.
   */
  async people(kind: DocumentKind, ids: readonly string[]): Promise<DocumentPerson[]> {
    if (ids.length === 0) return [];
    const students = await this.db.tx.student.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
      select: studentSelect,
    });
    const found = students.map((s) => s.id);
    const year = await this.currentYear();
    const enrolments = year
      ? await this.db.tx.enrolment.findMany({
          where: { academicYearId: year.id, studentId: { in: found } },
          select: {
            studentId: true,
            roll: true,
            classLevel: { select: { nameBn: true, nameEn: true } },
            section: {
              select: { name: true, shift: { select: { nameBn: true, nameEn: true } } },
            },
            studyGroup: { select: { nameBn: true, nameEn: true } },
          },
        })
      : [];
    const enrolmentOf = new Map(enrolments.map((e) => [e.studentId, e]));
    const showsGuardian = fieldAllowed(kind, 'guardian.phone');
    const guardians = showsGuardian
      ? await this.db.tx.studentGuardian.findMany({
          where: { studentId: { in: found }, isPrimary: true },
          select: { studentId: true, guardian: { select: { phone: true } } },
        })
      : [];
    const phoneOf = new Map(guardians.map((g) => [g.studentId, g.guardian.phone]));
    const photos = await this.refs(students.map((s) => s.photoFileId));

    const byId = new Map(students.map((s) => [s.id, s]));
    return ids.flatMap((id) => {
      const s = byId.get(id);
      if (!s) return [];
      const e = enrolmentOf.get(id);
      const student: DocumentStudent = {
        id: s.id,
        code: s.studentCode,
        nameBn: s.nameBn,
        nameEn: s.nameEn,
        fatherNameBn: s.fatherNameBn,
        fatherNameEn: s.fatherNameEn,
        motherNameBn: s.motherNameBn,
        motherNameEn: s.motherNameEn,
        dateOfBirth: s.dateOfBirth ? dateFromDb(s.dateOfBirth) : null,
        bloodGroup: s.bloodGroup,
        gender: s.gender,
        religion: s.religion,
        birthRegistrationNo: s.birthRegistrationNo,
        presentAddress: s.presentAddress,
        permanentAddress: s.permanentAddress,
      };
      for (const [k, field] of Object.entries(PERSONAL_FIELDS)) {
        if (!fieldAllowed(kind, field)) {
          (student as unknown as Record<string, unknown>)[k] = null;
        }
      }
      return [
        {
          student,
          enrolment: e
            ? {
                year: year!.name,
                classBn: e.classLevel.nameBn,
                classEn: e.classLevel.nameEn,
                section: e.section?.name ?? null,
                groupBn: e.studyGroup?.nameBn ?? null,
                groupEn: e.studyGroup?.nameEn ?? null,
                shiftBn: e.section?.shift?.nameBn ?? null,
                shiftEn: e.section?.shift?.nameEn ?? null,
                roll: e.roll,
              }
            : null,
          guardian: showsGuardian ? { phone: phoneOf.get(id) ?? null } : null,
          photo: s.photoFileId ? (photos.get(s.photoFileId) ?? null) : null,
        },
      ];
    });
  }

  /** One student's DocumentData (the designer's live preview); 404 for an unknown one. */
  async preview(kind: DocumentKind, studentId: string): Promise<DocumentData> {
    const [person] = await this.people(kind, [studentId]);
    if (!person) throw apiError(404, 'NOT_FOUND', 'No such student');
    return documentDataFor(await this.common(), person);
  }
}
