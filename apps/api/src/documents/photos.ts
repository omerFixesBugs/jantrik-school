import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PHOTOS_PER_REQUEST, PHOTO_REQUEST_LIMIT } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { Db } from '../tenancy/db.service.js';

/** One multipart answer: its Content-Type (with the boundary) and its body. */
export interface MultipartBody {
  contentType: string;
  body: Buffer;
}

/**
 * Photos for a print in one answer (sprint 1 P8, review focus 4): at most 20 students a request,
 * one `multipart/form-data` part per student who has a photo, named by the student's id (the
 * browser's `Response.formData()` reads it, no dependency). Students of another institute, without
 * a photo or deactivated are simply absent. One request instead of one per photo: a class of 100
 * is 5 requests, within the per-person limit, and the page keeps every image it fetched.
 */
@Injectable()
export class DocumentPhotos {
  constructor(
    private readonly db: Db,
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly limiter: RateLimiter,
    private readonly context: RequestContext,
  ) {}

  async batch(studentIds: readonly string[]): Promise<MultipartBody> {
    // Each answer reads up to 20 photos' bytes: at most 30 a minute per person (P8-x12), on top
    // of the API's request limit; a class of 100 is 5.
    await this.limiter.consume({
      key: `document-photos:${this.context.requirePrincipal().userId}`,
      ...PHOTO_REQUEST_LIMIT,
    });
    const ids = [...new Set(studentIds)];
    if (ids.length > PHOTOS_PER_REQUEST) {
      throw apiError(422, 'TOO_MANY', `At most ${PHOTOS_PER_REQUEST} photos per request`, {
        count: ids.length,
        max: PHOTOS_PER_REQUEST,
      });
    }
    const students = await this.db.tx.student.findMany({
      where: { id: { in: ids }, deletedAt: null, photoFileId: { not: null } },
      select: { id: true, photoFileId: true },
    });
    const boundary = `jantrik-${randomBytes(18).toString('hex')}`;
    const chunks: Buffer[] = [];
    for (const s of students) {
      const file = await this.files.get(s.photoFileId!);
      if (!file) continue;
      // The id is a uuid (from the database), the type one of the stored formats: no header
      // value comes from the request.
      chunks.push(
        Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${s.id}"; filename="${s.id}"\r\n` +
            `Content-Type: ${file.mime}\r\n\r\n`,
          'latin1',
        ),
        file.bytes,
        Buffer.from('\r\n', 'latin1'),
      );
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`, 'latin1'));
    return {
      contentType: `multipart/form-data; boundary=${boundary}`,
      body: Buffer.concat(chunks),
    };
  }
}
