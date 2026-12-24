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
  createWebsitePostSchema,
  updateWebsitePageSchema,
  updateWebsitePictureSchema,
  updateWebsitePostSchema,
  websiteSettingsSchema,
  websiteUploadQuerySchema,
  type WebsiteGalleryView,
  type WebsitePageSummary,
  type WebsitePageView,
  type WebsitePictureView,
  type WebsitePostView,
  type WebsiteSettingsView,
  type WebsiteSnapshot,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { AppearanceModule } from '../appearance/appearance.module.js';
import { OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUpload, sendStoredImage, type UploadedImage } from '../files/files.module.js';
import { InstituteProfileModule } from '../institute/institute-profile.module.js';
import { NoticesModule } from '../notices/notices.module.js';
import { WebsiteGalleryService } from './website-gallery.service.js';
import { WebsitePostsService } from './website-posts.service.js';
import { WebsiteService } from './website.service.js';

class SettingsDto extends zodDto(websiteSettingsSchema) {}
class UpdatePageDto extends zodDto(updateWebsitePageSchema) {}
class CreatePostDto extends zodDto(createWebsitePostSchema) {}
class UpdatePostDto extends zodDto(updateWebsitePostSchema) {}
class UploadQueryDto extends zodDto(websiteUploadQuerySchema) {}
class UpdatePictureDto extends zodDto(updateWebsitePictureSchema) {}

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const Kind = () => Param('kind', new ParseEnumPipe(WEBSITE_PAGE_KINDS));

/**
 * The institute website builder, phase 1 (item 8c, docs/website.md): the editor and the draft's
 * snapshot for the in-app preview. Module CORE, OWNER/ADMIN only (P2-8c.9, P2-8c.11). Nothing
 * here is public: the public read, its role and the hostnames are phase 3 (Tier C).
 */
@Controller('website')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class WebsiteController {
  constructor(
    private readonly site: WebsiteService,
    private readonly posts: WebsitePostsService,
    private readonly gallery: WebsiteGalleryService,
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

  /** Copies a notice's text (P2-8c.17). */
  @Post('posts/from-notice/:noticeId')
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
}

@Module({
  imports: [InstituteProfileModule, AppearanceModule, NoticesModule],
  controllers: [WebsiteController],
  providers: [WebsiteService, WebsitePostsService, WebsiteGalleryService],
})
export class WebsiteModule {}
