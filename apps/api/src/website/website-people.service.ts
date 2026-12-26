import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, WebsitePersonGroup } from '@jantrik/db';
import {
  STAFF_ROLE_VALUES,
  WEBSITE_LIMITS,
  type CreateWebsitePerson,
  type UpdateWebsitePerson,
  type WebsitePeopleView,
  type WebsitePersonView,
  type WebsiteStaffOption,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { PayrollDesignations } from '../payroll/payroll-designations.js';
import { Db } from '../tenancy/db.service.js';
import { personView } from './website-views.js';
import { WebsiteService } from './website.service.js';

/** Control and direction-override characters a copied name never keeps (the CHECKs refuse them). */
// eslint-disable-next-line no-control-regex
const CONTROLS_IN_LINE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

/** A copied line: controls turned to spaces, spaces collapsed, at most `max` characters. */
const line = (value: string | null | undefined, max: number): string | null => {
  const v = [...(value ?? '').replace(CONTROLS_IN_LINE, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, max)
    .join('')
    .trim();
  return v || null;
};

const STAFF_ROLES = [...STAFF_ROLE_VALUES];

/** The order people show in: by group (TEACHER, STAFF, COMMITTEE), then their place, then age. */
const ORDER: Prisma.WebsitePersonOrderByWithRelationInput[] = [
  { group: 'asc' },
  { sortOrder: 'asc' },
  { createdAt: 'asc' },
];

/**
 * The people page's people (item 8c phase 2a, docs/website.md, P2-8c.22 to .24): teachers, staff
 * and the committee, written here or copied once from a staff profile (names and the payroll
 * designation as text; never a phone, an e-mail or a photo). A photo is one of the gallery's
 * pictures. OWNER/ADMIN only (the controller's roles); at most 200 a site, counted under the site's
 * lock; edits from the copy the form opened on (409 STALE); every write audited. Nothing is public.
 */
@Injectable()
export class WebsitePeopleService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly site: WebsiteService,
    private readonly designations: PayrollDesignations,
  ) {}

  private get userId(): string {
    return this.context.requirePrincipal().userId;
  }

  /** GET /website/people: by group, each in its order. */
  async list(): Promise<WebsitePeopleView> {
    const rows = await this.db.tx.websitePerson.findMany({ orderBy: ORDER });
    return { people: rows.map(personView), max: WEBSITE_LIMITS.people };
  }

  /** The site holds at most WEBSITE_LIMITS.people (under the site's lock, P2-8c.24). */
  private async assertRoom(): Promise<void> {
    await this.site.lockSite();
    if ((await this.db.tx.websitePerson.count()) >= WEBSITE_LIMITS.people) {
      throw apiError(409, 'PEOPLE_FULL', 'The website holds the most people it can; delete one', {
        max: WEBSITE_LIMITS.people,
      });
    }
  }

  /** A photo is one of this institute's gallery pictures (P2-8c.23): 422 PICTURE_NOT_FOUND. */
  private async checkPhoto(itemId: string | null): Promise<void> {
    if (itemId === null) return;
    const found = await this.db.tx.websiteGalleryItem.findUnique({
      where: { id: itemId },
      select: { id: true },
    });
    if (!found) {
      throw apiError(422, 'PICTURE_NOT_FOUND', 'Choose a picture from the gallery', { itemId });
    }
  }

  /** The place after the group's last person. */
  private async nextPlace(group: WebsitePersonGroup): Promise<number> {
    const last = await this.db.tx.websitePerson.aggregate({
      where: { group },
      _max: { sortOrder: true },
    });
    return Math.min((last._max.sortOrder ?? -1) + 1, 10_000);
  }

  /** POST /website/people: written by hand, at the end of its group. */
  async create(input: CreateWebsitePerson): Promise<WebsitePersonView> {
    await this.assertRoom();
    await this.checkPhoto(input.photoItemId);
    const row = await this.db.tx.websitePerson.create({
      data: {
        tenantId: this.context.requireTenantId(),
        group: input.group,
        nameBn: input.name.bn,
        nameEn: input.name.en || null,
        designationBn: input.designation.bn || null,
        designationEn: input.designation.en || null,
        photoItemId: input.photoItemId,
        sortOrder: await this.nextPlace(input.group),
        createdById: this.userId,
        updatedById: this.userId,
      },
    });
    await this.audit.record({
      entity: 'website_person',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        group: row.group,
        name: row.nameBn,
        designation: row.designationBn,
        photoItemId: row.photoItemId,
      },
    });
    return personView(row);
  }

  /**
   * GET /website/people/staff: the institute's active staff to add from (P2-8c.22), each with the
   * name the institute knows them by and their payroll designation, and whether they are on the
   * website already. Never a phone or an e-mail.
   */
  async staff(): Promise<WebsiteStaffOption[]> {
    const tx = this.db.tx;
    const memberships = await tx.membership.findMany({
      where: { status: 'ACTIVE', role: { in: STAFF_ROLES } },
      select: { userId: true },
    });
    const userIds = [...new Set(memberships.map((m) => m.userId))];
    if (userIds.length === 0) return [];
    const [profiles, designations] = await Promise.all([
      tx.staffProfile.findMany({
        where: { userId: { in: userIds } },
        select: { id: true, userId: true, name: true, nameBn: true },
      }),
      this.designations.byUser(userIds),
    ]);
    const added = new Map(
      (
        await tx.websitePerson.findMany({
          where: { staffProfileId: { in: profiles.map((p) => p.id) } },
          select: { id: true, staffProfileId: true },
        })
      ).map((p) => [p.staffProfileId!, p.id]),
    );
    return profiles
      .map((p) => {
        const names = copiedNames(p);
        const d = designations.get(p.userId);
        return {
          staffProfileId: p.id,
          name: { bn: names?.bn ?? '', en: names?.en ?? '' },
          designation: {
            bn: line(d?.bn, WEBSITE_LIMITS.designation) ?? '',
            en: line(d?.en, WEBSITE_LIMITS.designation) ?? '',
          },
          personId: added.get(p.id) ?? null,
        };
      })
      .filter((o) => o.name.bn !== '')
      .sort((a, b) => a.name.bn.localeCompare(b.name.bn, 'bn'));
  }

  /**
   * POST /website/people/from-staff/:staffProfileId (P2-8c.22): the staff profile's names and the
   * payroll designation, copied once as text; never the phone or a photo. Another institute's
   * profile is not found here (404); someone without an active staff membership is 422
   * STAFF_NOT_ACTIVE; a second copy is 409 STAFF_ADDED. A teacher goes under TEACHER, anyone
   * else under STAFF (the editor may move them).
   */
  async fromStaff(staffProfileId: string): Promise<WebsitePersonView> {
    const tx = this.db.tx;
    const profile = await tx.staffProfile.findUnique({
      where: { id: staffProfileId },
      select: { id: true, userId: true, name: true, nameBn: true },
    });
    if (!profile) throw new NotFoundException('Staff member not found');
    const roles = await tx.membership.findMany({
      where: { userId: profile.userId, status: 'ACTIVE', role: { in: STAFF_ROLES } },
      select: { role: true },
    });
    if (roles.length === 0) {
      throw apiError(422, 'STAFF_NOT_ACTIVE', 'Only an active staff member can be added');
    }
    // Under the site's lock: one already on the website is STAFF_ADDED, even on a full site.
    await this.site.lockSite();
    const copied = await tx.websitePerson.findFirst({
      where: { staffProfileId },
      select: { id: true },
    });
    if (copied) {
      throw apiError(409, 'STAFF_ADDED', 'This staff member is already on the website', {
        personId: copied.id,
      });
    }
    await this.assertRoom();
    const names = copiedNames(profile);
    if (!names) throw apiError(422, 'STAFF_NO_NAME', 'The staff member has no name to copy');
    const designation = (await this.designations.byUser([profile.userId])).get(profile.userId);
    const group: WebsitePersonGroup = roles.some((r) => r.role === 'TEACHER') ? 'TEACHER' : 'STAFF';
    const row = await tx.websitePerson.create({
      data: {
        tenantId: this.context.requireTenantId(),
        group,
        nameBn: names.bn,
        nameEn: names.en,
        designationBn: line(designation?.bn, WEBSITE_LIMITS.designation),
        designationEn: line(designation?.en, WEBSITE_LIMITS.designation),
        staffProfileId,
        sortOrder: await this.nextPlace(group),
        createdById: this.userId,
        updatedById: this.userId,
      },
    });
    await this.audit.record({
      entity: 'website_person',
      entityId: row.id,
      action: 'CREATE',
      newValues: { group, name: row.nameBn, designation: row.designationBn, staffProfileId },
    });
    return personView(row);
  }

  /** PATCH /website/people/:id: only what changed, from the copy the form opened on. */
  async update(id: string, input: UpdateWebsitePerson): Promise<WebsitePersonView> {
    const tx = this.db.tx;
    // A move to another group takes the group's next place, so it holds the site's lock as a
    // new person does (taken before the row's, the order every writer here follows).
    if (input.group !== undefined && input.sortOrder === undefined) await this.site.lockSite();
    await tx.$queryRaw`SELECT id FROM public.website_people WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.websitePerson.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Person not found');
    if (before.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw apiError(409, 'STALE', 'Someone changed this person meanwhile: reload and try again');
    }
    const data: Prisma.WebsitePersonUncheckedUpdateInput = {};
    const oldValues: Record<string, Prisma.InputJsonValue | null> = {};
    const newValues: Record<string, Prisma.InputJsonValue | null> = {};
    const set = (
      key: string,
      was: Prisma.InputJsonValue | null,
      now: Prisma.InputJsonValue | null,
    ) => {
      oldValues[key] = was;
      newValues[key] = now;
    };
    if (input.group !== undefined && input.group !== before.group) {
      data.group = input.group;
      set('group', before.group, input.group);
    }
    if (input.name) {
      const en = input.name.en || null;
      if (input.name.bn !== before.nameBn || en !== before.nameEn) {
        data.nameBn = input.name.bn;
        data.nameEn = en;
        set('name', { bn: before.nameBn, en: before.nameEn }, { bn: input.name.bn, en });
      }
    }
    if (input.designation) {
      const bn = input.designation.bn || null;
      const en = input.designation.en || null;
      if (bn !== before.designationBn || en !== before.designationEn) {
        data.designationBn = bn;
        data.designationEn = en;
        set('designation', { bn: before.designationBn, en: before.designationEn }, { bn, en });
      }
    }
    if (input.photoItemId !== undefined && input.photoItemId !== before.photoItemId) {
      await this.checkPhoto(input.photoItemId);
      data.photoItemId = input.photoItemId;
      set('photoItemId', before.photoItemId, input.photoItemId);
    }
    // A new group without a place: the end of that group (as a new person), not the old number.
    const sortOrder =
      input.sortOrder ?? (data.group ? await this.nextPlace(input.group!) : undefined);
    if (sortOrder !== undefined && sortOrder !== before.sortOrder) {
      data.sortOrder = sortOrder;
      set('sortOrder', before.sortOrder, sortOrder);
    }
    if (Object.keys(data).length === 0) return personView(before);
    const after = await tx.websitePerson.update({
      where: { id },
      data: { ...data, updatedById: this.userId },
    });
    await this.audit.record({
      entity: 'website_person',
      entityId: id,
      action: 'UPDATE',
      oldValues,
      newValues,
    });
    return personView(after);
  }

  /** DELETE /website/people/:id: the website's row only (a staff profile stays as it is). */
  async remove(id: string): Promise<void> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT id FROM public.website_people WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.websitePerson.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Person not found');
    await tx.websitePerson.delete({ where: { id } });
    await this.audit.record({
      entity: 'website_person',
      entityId: id,
      action: 'DELETE',
      oldValues: {
        group: before.group,
        name: before.nameBn,
        staffProfileId: before.staffProfileId,
      },
    });
  }
}

/**
 * The names a staff profile gives the website (P2-8c.22): its Bangla name as Bangla and its other
 * name as English, or the one name as Bangla; null when nothing printable is left.
 */
function copiedNames(p: {
  name: string;
  nameBn: string | null;
}): { bn: string; en: string | null } | null {
  const other = line(p.name, WEBSITE_LIMITS.personName);
  const bn = line(p.nameBn, WEBSITE_LIMITS.personName);
  if (bn) return { bn, en: other && other !== bn ? other : null };
  return other ? { bn: other, en: null } : null;
}
