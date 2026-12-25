import {
  Global,
  HttpException,
  Inject,
  Injectable,
  Module,
  UseGuards,
  UseInterceptors,
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { SUPPORT_LIMITS, UPLOAD_MAX_BYTES, type StoredFileKind } from '@jantrik/shared';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { FILE_STORE, type FileStore, type StoredFileMeta } from './file-store.js';
import { ImageService, type ProcessedImage } from './image.service.js';
import { PostgresFileStore } from './postgres-file-store.js';
import { ScreenshotsUploadGuard, UploadGuard, UploadLimits } from './upload-limits.js';

/** What multer hands over for the `file` field (memory storage). */
export interface UploadedImage {
  buffer: Buffer;
}

/** Uploads per person per 10 minutes (decision F8): each one costs CPU to re-encode. */
export const UPLOADS_PER_USER = 60;

/**
 * A multipart route with one image in the field `file`: at most UPLOAD_MAX_BYTES (bigger: 413),
 * one file and no other fields. The type and name the browser sends are never trusted. UploadGuard
 * runs first: a bounded number of uploads in flight per process and per person, a slot given
 * back when the response closes, and a body that has not arrived in 60 s dropped.
 */
export const ImageUpload = () =>
  applyDecorators(
    UseGuards(UploadGuard),
    UseInterceptors(
      FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 0 } }),
    ),
  );

/** The multipart field a support ticket's screenshots come in. */
export const SCREENSHOTS_FIELD = 'screenshots';

const ScreenshotFiles = FilesInterceptor(SCREENSHOTS_FIELD, SUPPORT_LIMITS.screenshots, {
  // The text fields of a ticket (subject, category, body: 5000 characters of up to 4 bytes).
  limits: {
    fileSize: SUPPORT_LIMITS.screenshotBytes,
    files: SUPPORT_LIMITS.screenshots,
    fields: 3,
    fieldSize: 64 * 1024,
    parts: SUPPORT_LIMITS.screenshots + 3,
  },
});

/**
 * multer's refusals of screenshots in words a person can act on (the owner's decision of 20 Dec
 * 2026): one over 5 MB is 422 SCREENSHOT_TOO_LARGE as it streams, before anything is decoded;
 * more than SUPPORT_LIMITS.screenshots in one request is 422 SCREENSHOT_LIMIT. Any other multipart
 * fault keeps Nest's answer (400; 415 for a multipart type that is not form-data).
 */
export function screenshotUploadError(error: unknown): unknown {
  if (!(error instanceof HttpException)) return error;
  const cause = error.cause as { code?: unknown; field?: unknown } | undefined;
  if (cause?.code === 'LIMIT_FILE_SIZE') {
    return apiError(
      422,
      'SCREENSHOT_TOO_LARGE',
      `A screenshot can be at most ${SUPPORT_LIMITS.screenshotBytes / 1024 / 1024} MB`,
      { maxBytes: SUPPORT_LIMITS.screenshotBytes },
    );
  }
  if (
    cause?.code === 'LIMIT_FILE_COUNT' ||
    (cause?.code === 'LIMIT_UNEXPECTED_FILE' && cause.field === SCREENSHOTS_FIELD)
  ) {
    return apiError(
      422,
      'SCREENSHOT_LIMIT',
      `At most ${SUPPORT_LIMITS.screenshots} screenshots a ticket`,
      { limit: SUPPORT_LIMITS.screenshots },
    );
  }
  return error;
}

/** Reads a support message's screenshots (multer, in memory), its refusals in words. */
@Injectable()
export class ScreenshotsInterceptor implements NestInterceptor {
  private readonly files = new ScreenshotFiles();

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    try {
      return await this.files.intercept(ctx, next);
    } catch (error) {
      throw screenshotUploadError(error);
    }
  }
}

/**
 * A route taking JSON, or multipart with up to SUPPORT_LIMITS.screenshots images in the field
 * `screenshots` (each at most 5 MB) and its text fields: a support ticket and its reply. A
 * multipart request takes upload slots first (ScreenshotsUploadGuard); JSON is read as always.
 * The type and name the browser sends are never trusted (ImageService decides by the bytes).
 */
export const ScreenshotUploads = () =>
  applyDecorators(UseGuards(ScreenshotsUploadGuard), UseInterceptors(ScreenshotsInterceptor));

/** An upload ready to store: re-encoded, its kind known. */
export type PreparedImage = ProcessedImage & { kind: StoredFileKind };

/**
 * Upload → ImageService → FileStore, with the per-person limit. In two steps (from the review):
 * `prepare` touches no database (routes marked @OwnTransaction call it before opening their
 * transaction); `store` puts the file in the request's transaction.
 */
@Injectable()
export class ImageUploads {
  constructor(
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly images: ImageService,
    private readonly limiter: RateLimiter,
    private readonly context: RequestContext,
  ) {}

  async prepare(kind: StoredFileKind, upload: UploadedImage | undefined): Promise<PreparedImage> {
    if (!upload?.buffer?.length) {
      throw apiError(400, 'FILE_REQUIRED', 'Choose an image to upload', { field: 'file' });
    }
    await this.limiter.consume({
      key: `file-upload:${this.context.requirePrincipal().userId}`,
      limit: UPLOADS_PER_USER,
      windowSec: 600,
    });
    return { kind, ...(await this.images.process(kind, upload.buffer)) };
  }

  store(image: PreparedImage, replaces: string | null): Promise<StoredFileMeta> {
    return this.files.put(image, { replaces });
  }
}

/**
 * Sends a stored image from an entity route (never /files/:id): a strong ETag (its SHA-256),
 * `Cache-Control: private, no-cache`, and 304 for a matching If-None-Match without reading the
 * bytes. 404 when there is no file.
 */
export async function sendStoredImage(
  files: FileStore,
  id: string | null,
  req: Request,
  res: Response,
): Promise<void> {
  const meta = id ? await files.meta(id) : null;
  if (!meta) throw apiError(404, 'NOT_FOUND', 'No image');
  res.setHeader('ETag', `"${meta.sha256}"`);
  res.setHeader('Cache-Control', 'private, no-cache');
  if (req.fresh) {
    res.status(304).end();
    return;
  }
  const file = await files.get(meta.id);
  if (!file) throw apiError(404, 'NOT_FOUND', 'No image');
  res.type(file.mime);
  res.send(file.bytes);
}

@Global()
@Module({
  providers: [
    ImageService,
    ImageUploads,
    UploadLimits,
    UploadGuard,
    ScreenshotsUploadGuard,
    { provide: FILE_STORE, useClass: PostgresFileStore },
  ],
  exports: [
    ImageService,
    ImageUploads,
    UploadLimits,
    UploadGuard,
    ScreenshotsUploadGuard,
    FILE_STORE,
  ],
})
export class FilesModule {}
