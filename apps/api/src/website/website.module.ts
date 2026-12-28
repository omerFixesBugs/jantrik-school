import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
} from '@nestjs/common';
import type { WebsitePageKind } from '@jantrik/db';
import {
  WEBSITE_PAGE_KINDS,
  createWebsiteOwnPageSchema,
  createWebsitePersonSchema,
  createWebsitePostSchema,
  updateWebsiteOwnPageSchema,
  updateWebsitePageSchema,
  updateWebsitePersonSchema,
  updateWebsitePictureSchema,
  updateWebsitePostSchema,
  websitePublicationsQuerySchema,
  websitePublishSchema,
  websiteUnpublishSchema,
  websiteSettingsSchema,
  websiteUploadQuerySchema,
  type WebsiteGalleryView,
  type WebsiteOwnPagesView,
  type WebsiteOwnPageView,
  type WebsitePageSummary,
  type WebsitePageView,
  type WebsitePeopleView,
  type WebsitePersonView,
  type WebsitePictureView,
  type WebsitePostView,
  type WebsitePublicationsPage,
  type WebsitePublishedView,
  type WebsitePublishingView,
  type WebsiteSettingsView,
  type WebsiteSnapshot,
  type WebsiteStaffOption,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { AppearanceModule } from '../appearance/appearance.module.js';
import { OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../files/files.module.js';
import { InstituteProfileModule } from '../institute/institute-profile.module.js';
import { NoticesModule } from '../notices/notices.module.js';
import { PayrollDesignationsModule } from '../payroll/payroll-designations.js';
import { WebsiteGalleryService } from './website-gallery.service.js';
import { WebsiteOwnPagesService } from './website-own-pages.service.js';
import { WebsitePeopleService } from './website-people.service.js';
import { WebsitePostsService } from './website-posts.service.js';
import { WebsitePublishingService } from './website-publishing.service.js';
import { WebsiteService } from './website.service.js';

class SettingsDto extends zodDto(websiteSettingsSchema) {}
class UpdatePageDto extends zodDto(updateWebsitePageSchema) {}
class CreatePostDto extends zodDto(createWebsitePostSchema) {}
class UpdatePostDto extends zodDto(updateWebsitePostSchema) {}
class UploadQueryDto extends zodDto(websiteUploadQuerySchema) {}
class UpdatePictureDto extends zodDto(updateWebsitePictureSchema) {}
class CreatePersonDto extends zodDto(createWebsitePersonSchema) {}
class UpdatePersonDto extends zodDto(updateWebsitePersonSchema) {}
class CreateOwnPageDto extends zodDto(createWebsiteOwnPageSchema) {}
class UpdateOwnPageDto extends zodDto(updateWebsiteOwnPageSchema) {}
class PublishDto extends zodDto(websitePublishSchema) {}
class UnpublishDto extends zodDto(websiteUnpublishSchema) {}
class PublicationsQueryDto extends zodDto(websitePublicationsQuerySchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const Kind = () => Param('kind', new ParseEnumPipe(WEBSITE_PAGE_KINDS));

/**
 * The institute website builder, phases 1, 2a and 2b (item 8c, docs/website.md): the editor
 * (pages, notices, the gallery, the people, the institute's own pages, settings), the draft's
 * snapshot for the in-app preview, and publishing (the OWNER only). Module CORE, OWNER/ADMIN
 * (P2-8c.9, P2-8c.11). Nothing here is public: the public read, its role and the hostnames are
 * phase 3 (Tier C).
 */
@Controller('website')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class WebsiteController {
  constructor(
    private readonly site: WebsiteService,
    private readonly posts: WebsitePostsService,
    private readonly gallery: WebsiteGalleryService,
    private readonly people: WebsitePeopleService,
    private readonly ownPages: WebsiteOwnPagesService,
    private readonly publishing: WebsitePublishingService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  // ─────────────────────────── Settings and pages ───────────────────────────

  @Get('settings')
  settings(): Promise<WebsiteSettingsView> {
    return this.site.settings();
  }

  @Put('settings')
  saveSettings(@Body() dto: SettingsDto): Promise<WebsiteSettingsView> {
    return this.site.saveSettings(dto);
  }

  @Get('pages')
  pages(): Promise<WebsitePageSummary[]> {
    return this.site.pages();
  }

  @Get('pages/:kind')
  page(@Kind() kind: WebsitePageKind): Promise<WebsitePageView> {
    return this.site.page(kind);
  }

  @Patch('pages/:kind')
  updatePage(@Kind() kind: WebsitePageKind, @Body() dto: UpdatePageDto): Promise<WebsitePageView> {
    return this.site.updatePage(kind, dto);
  }

  /** The whole draft as one snapshot: the shape the public part will read (phase 3). */
  @Get('preview')
  preview(): Promise<WebsiteSnapshot> {
    return this.site.preview();
  }

  // ─────────────────────────── Public notices (posts) ───────────────────────────

  @Get('posts')
  postList(): Promise<WebsitePostView[]> {
    return this.posts.list();
  }

  @Post('posts')
  createPost(@Body() dto: CreatePostDto): Promise<WebsitePostView> {
    return this.posts.create(dto);
  }

  /** Copies a notice's text (P2-8c.17); the notices' module too (SS-2a.6). */
  @Post('posts/from-notice/:noticeId')
  @RequireModule('NOTICES')
  fromNotice(@Id('noticeId') noticeId: string): Promise<WebsitePostView> {
    return this.posts.fromNotice(noticeId);
  }

  @Get('posts/:id')
  post(@Id() id: string): Promise<WebsitePostView> {
    return this.posts.one(id);
  }

  @Patch('posts/:id')
  updatePost(@Id() id: string, @Body() dto: UpdatePostDto): Promise<WebsitePostView> {
    return this.posts.update(id, dto);
  }

  @Delete('posts/:id')
  @HttpCode(204)
  removePost(@Id() id: string): Promise<void> {
    return this.posts.remove(id);
  }

  // ─────────────────────────── The gallery ───────────────────────────

  @Get('gallery')
  galleryList(): Promise<WebsiteGalleryView> {
    return this.gallery.list();
  }

  /** multipart/form-data with `file` (JPEG, PNG or WebP, at most 5 MB); the album in the query. */
  @Post('gallery')
  @OwnTransaction()
  @ImageUpload()
  upload(
    @UploadedFile() file: UploadedImage | undefined,
    @Query() query: UploadQueryDto,
  ): Promise<WebsitePictureView> {
    return this.gallery.upload(file, query);
  }

  @Patch('gallery/:id')
  updatePicture(@Id() id: string, @Body() dto: UpdatePictureDto): Promise<WebsitePictureView> {
    return this.gallery.update(id, dto);
  }

  @Delete('gallery/:id')
  @HttpCode(204)
  removePicture(@Id() id: string): Promise<void> {
    return this.gallery.remove(id);
  }

  /** The picture (WebP or JPEG), for the editor and the preview: never public in phase 1. */
  @Get('gallery/:id/image')
  async image(@Id() id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await sendStoredImage(this.files, await this.gallery.imageFileId(id), req, res);
  }

  // ─────────────────────────── People (phase 2a) ───────────────────────────

  @Get('people')
  personList(): Promise<WebsitePeopleView> {
    return this.people.list();
  }

  @Post('people')
  createPerson(@Body() dto: CreatePersonDto): Promise<WebsitePersonView> {
    return this.people.create(dto);
  }

  /** The active staff to add from: names and the payroll designation, never a phone. */
  @Get('people/staff')
  staffOptions(): Promise<WebsiteStaffOption[]> {
    return this.people.staff();
  }

  /** Copies a staff member's names and designation, once (P2-8c.22). */
  @Post('people/from-staff/:staffProfileId')
  fromStaff(@Id('staffProfileId') staffProfileId: string): Promise<WebsitePersonView> {
    return this.people.fromStaff(staffProfileId);
  }

  @Patch('people/:id')
  updatePerson(@Id() id: string, @Body() dto: UpdatePersonDto): Promise<WebsitePersonView> {
    return this.people.update(id, dto);
  }

  @Delete('people/:id')
  @HttpCode(204)
  removePerson(@Id() id: string): Promise<void> {
    return this.people.remove(id);
  }

  // ─────────────────────────── The institute's own pages (phase 2a) ───────────────────────────

  @Get('own-pages')
  ownPageList(): Promise<WebsiteOwnPagesView> {
    return this.ownPages.list();
  }

  @Post('own-pages')
  createOwnPage(@Body() dto: CreateOwnPageDto): Promise<WebsiteOwnPageView> {
    return this.ownPages.create(dto);
  }

  @Get('own-pages/:id')
  ownPage(@Id() id: string): Promise<WebsiteOwnPageView> {
    return this.ownPages.one(id);
  }

  @Patch('own-pages/:id')
  updateOwnPage(@Id() id: string, @Body() dto: UpdateOwnPageDto): Promise<WebsiteOwnPageView> {
    return this.ownPages.update(id, dto);
  }

  /** An own page only: the fixed pages (`pages/:kind`) are never deleted (P2-8c.21). */
  @Delete('own-pages/:id')
  @HttpCode(204)
  removeOwnPage(@Id() id: string): Promise<void> {
    return this.ownPages.remove(id);
  }

  // ─────────────────────────── Publishing (phase 2b) ───────────────────────────

  /** The state, the latest publish and offline, the draft against it (OWNER and ADMIN read). */
  @Get('publishing')
  publishingState(): Promise<WebsitePublishingView> {
    return this.publishing.view();
  }

  /** The draft as the published version (P2-8c.2): the OWNER only (P2-8c.9). Not public yet. */
  @Post('publish')
  @Roles('OWNER')
  publish(@Body() dto: PublishDto): Promise<WebsitePublishingView> {
    return this.publishing.publish(dto);
  }

  /** Take the site offline: the OWNER only (P2-8c.9). */
  @Post('unpublish')
  @Roles('OWNER')
  unpublish(@Body() dto: UnpublishDto): Promise<WebsitePublishingView> {
    return this.publishing.unpublish(dto);
  }

  /** The publish history, newest first (never a snapshot). */
  @Get('publications')
  publications(@Query() query: PublicationsQueryDto): Promise<WebsitePublicationsPage> {
    return this.publishing.list(query);
  }

  /** The latest publish's snapshot, for the preview's published view (404: never published). */
  @Get('publications/latest')
  latestPublication(): Promise<WebsitePublishedView> {
    return this.publishing.latestPublished();
  }
}

@Module({
  imports: [InstituteProfileModule, AppearanceModule, NoticesModule, PayrollDesignationsModule],
  controllers: [WebsiteController],
  providers: [
    WebsiteService,
    WebsitePostsService,
    WebsiteGalleryService,
    WebsitePeopleService,
    WebsiteOwnPagesService,
    WebsitePublishingService,
  ],
})
export class WebsiteModule {}
