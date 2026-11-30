import { Module } from '@nestjs/common';
import { InstituteProfileModule } from '../institute/institute-profile.module.js';
import { DocumentDataService } from './document-data.service.js';
import { DocumentLayouts } from './document-layouts.service.js';

/**
 * What documents print (the profile's fields, labels, images) and the layout an exam paper prints
 * with (sprint 1 P9b). Its own module so the exams module can use it for admit cards and report
 * cards while the documents module imports the exams module's readers: no cycle between them.
 */
@Module({
  imports: [InstituteProfileModule],
  providers: [DocumentDataService, DocumentLayouts],
  exports: [DocumentDataService, DocumentLayouts],
})
export class DocumentDataModule {}
