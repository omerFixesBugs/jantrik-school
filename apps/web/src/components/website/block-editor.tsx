'use client';

import {
  WEBSITE_BLOCK_TYPES,
  WEBSITE_LIMITS,
  WEBSITE_PERSON_GROUPS,
  pickText,
  safeHref,
  type WebsiteBlock,
  type WebsiteBlockType,
  type WebsitePersonGroup,
  type WebsitePictureView,
} from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField, TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import { BiField } from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { useAuthedImage } from '@/lib/authed-image';
import { idPart } from '@/lib/documents/ids';
import { cn } from '@/lib/utils';
import {
  MAX_PICTURES_IN_BLOCK,
  MAX_POSTS_IN_BLOCK,
  albumsOf,
  clampCount,
  missingPictures,
  moveItem,
  newBlock,
  pictureNumbers,
  type DraftBlock,
} from '@/lib/website/blocks';

/**
 * A page's blocks (phase 2 item 8c, P2-8c.4): each with its fields, bn and en side by side (one
 * under the other on a phone), moved up or down, removed; a new one added at the end. Text is
 * plain text; a link is an http(s) address; a picture is one of the gallery's (P2-8c.13).
 */
export function BlockList({
  blocks,
  onChange,
  pictures,
  problems,
}: {
  blocks: DraftBlock[];
  onChange: (blocks: DraftBlock[]) => void;
  pictures: WebsitePictureView[];
  /** Positions of the blocks the schema refuses (shown after a save was tried). */
  problems: Set<number>;
}) {
  const t = useTranslations('website.editor');
  const [type, setType] = useState<WebsiteBlockType>('text');
  const full = blocks.length >= WEBSITE_LIMITS.blocks;
  // A picture deleted from the gallery since: said on its block at once, not only after a save.
  const gone = missingPictures(
    blocks.map((d) => d.block),
    new Set(pictures.map((p) => p.id)),
  );
  const set = (i: number, block: WebsiteBlock) =>
    onChange(blocks.map((d, j) => (j === i ? { ...d, block } : d)));
  return (
    <div className="flex flex-col gap-4">
      {blocks.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('empty')}</p>
      ) : (
        <ol className="flex flex-col gap-4" data-testid="website-blocks">
          {blocks.map((d, i) => (
            <li
              key={d.key}
              className={cn(
                'flex flex-col gap-3 rounded-lg border p-3',
                (problems.has(i) || gone.has(i)) && 'border-destructive',
              )}
              data-testid={`website-block-${i}`}
              data-type={d.block.type}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-medium">
                  {t('blockNumber', { n: i + 1 })}: {t(`types.${d.block.type}`)}
                </h4>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('moveUp')}
                    disabled={i === 0}
                    onClick={() => onChange(moveItem(blocks, i, -1))}
                  >
                    <ArrowUpIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('moveDown')}
                    disabled={i === blocks.length - 1}
                    onClick={() => onChange(moveItem(blocks, i, 1))}
                  >
                    <ArrowDownIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('remove')}
                    onClick={() => onChange(blocks.filter((_, j) => j !== i))}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </div>
              <BlockFields
                id={`block-${d.key}`}
                block={d.block}
                onChange={(b) => set(i, b)}
                pictures={pictures}
              />
              {gone.has(i) ? (
                <p className="text-destructive text-sm" role="alert">
                  {t('pictureGone')}
                </p>
              ) : (
                problems.has(i) && (
                  <p className="text-destructive text-sm" role="alert">
                    {t('blockProblem')}
                  </p>
                )
              )}
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          id="website-new-block"
          label={t('blockType')}
          value={type}
          onChange={(v) => setType(v as WebsiteBlockType)}
          options={WEBSITE_BLOCK_TYPES.map((b) => ({ value: b, label: t(`types.${b}`) }))}
          className="min-w-48"
        />
        <Button
          type="button"
          variant="outline"
          disabled={full}
          onClick={() => onChange([...blocks, newBlock(type, pictures[0]?.id ?? null)])}
          data-testid="website-add-block"
        >
          <PlusIcon aria-hidden />
          {t('addBlock')}
        </Button>
      </div>
      {full && (
        <p className="text-muted-foreground text-sm">
          {t('maxBlocks', { max: WEBSITE_LIMITS.blocks })}
        </p>
      )}
    </div>
  );
}

function BlockFields({
  id,
  block,
  onChange,
  pictures,
}: {
  id: string;
  block: WebsiteBlock;
  onChange: (b: WebsiteBlock) => void;
  pictures: WebsitePictureView[];
}) {
  const t = useTranslations('website.editor');
  const tc = useTranslations('website.common');
  switch (block.type) {
    case 'heading':
      return (
        <BiField
          id={id}
          label={t('headingField')}
          value={block.text}
          onChange={(text) => onChange({ ...block, text })}
          maxLength={WEBSITE_LIMITS.heading}
        />
      );
    case 'text':
      return (
        <BiField
          id={id}
          label={t('textField')}
          value={block.text}
          onChange={(text) => onChange({ ...block, text })}
          maxLength={WEBSITE_LIMITS.text}
          multiline
        />
      );
    case 'list':
      return (
        <div className="flex flex-col gap-3">
          {block.items.map((item, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <BiField
                  id={`${id}-item-${i}`}
                  label={t('item', { n: i + 1 })}
                  value={item}
                  onChange={(v) =>
                    onChange({ ...block, items: block.items.map((x, j) => (j === i ? v : x)) })
                  }
                  maxLength={WEBSITE_LIMITS.listItem}
                />
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('removeItem', { n: i + 1 })}
                disabled={block.items.length === 1}
                onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}
              >
                <XIcon aria-hidden />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={block.items.length >= WEBSITE_LIMITS.listItems}
            onClick={() => onChange({ ...block, items: [...block.items, { bn: '', en: '' }] })}
          >
            <PlusIcon aria-hidden />
            {t('addItem')}
          </Button>
        </div>
      );
    case 'link': {
      const unsafe = block.url.trim() !== '' && safeHref(block.url) === null;
      return (
        <div className="flex flex-col gap-3">
          <BiField
            id={id}
            label={t('label')}
            value={block.label}
            onChange={(label) => onChange({ ...block, label })}
            maxLength={WEBSITE_LIMITS.linkLabel}
          />
          <TextField
            id={`${id}-url`}
            label={t('url')}
            hint={t('urlHint')}
            value={block.url}
            onChange={(url) => onChange({ ...block, url })}
            maxLength={WEBSITE_LIMITS.url}
            error={unsafe ? t('urlProblem') : null}
            type="url"
            inputMode="url"
            dir="ltr"
            autoComplete="off"
            placeholder="https://"
          />
        </div>
      );
    }
    case 'image':
      return (
        <PictureChoice
          id={id}
          value={block.itemId}
          onChange={(itemId) => onChange({ ...block, itemId })}
          pictures={pictures}
        />
      );
    case 'contact':
      return <p className="text-muted-foreground text-sm">{t('contactNote')}</p>;
    case 'posts':
      return (
        <div className="flex flex-col gap-2">
          <CountField
            id={`${id}-count`}
            value={block.count}
            max={MAX_POSTS_IN_BLOCK}
            onChange={(count) => onChange({ ...block, count })}
          />
          <p className="text-muted-foreground text-sm">{t('postsNote')}</p>
        </div>
      );
    case 'gallery':
      return (
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            id={`${id}-album`}
            label={t('album')}
            value={block.album ?? ''}
            onChange={(v) => onChange({ ...block, album: v || null })}
            options={[
              { value: '', label: t('allAlbums') },
              ...[...new Set([...albumsOf(pictures), ...(block.album ? [block.album] : [])])].map(
                (a) => ({ value: a, label: a }),
              ),
            ]}
            className="min-w-48"
          />
          <CountField
            id={`${id}-count`}
            value={block.count}
            max={MAX_PICTURES_IN_BLOCK}
            onChange={(count) => onChange({ ...block, count })}
          />
        </div>
      );
    case 'people':
      return (
        <div className="flex flex-col gap-2">
          <SelectField
            id={`${id}-group`}
            label={t('group')}
            value={block.group ?? ''}
            onChange={(v) => onChange({ ...block, group: v ? (v as WebsitePersonGroup) : null })}
            options={[
              { value: '', label: t('allGroups') },
              ...WEBSITE_PERSON_GROUPS.map((g) => ({ value: g, label: tc(`groups.${g}`) })),
            ]}
            className="min-w-48"
          />
          <p className="text-muted-foreground text-sm">
            {t('peopleNote')}{' '}
            <Link href="/website/people" className="text-link underline">
              {t('peopleLink')}
            </Link>
          </p>
        </div>
      );
  }
}

function CountField({
  id,
  value,
  max,
  onChange,
}: {
  id: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const t = useTranslations('website.editor');
  return (
    <TextField
      id={id}
      label={t('count')}
      value={String(value)}
      onChange={(v) => onChange(clampCount(v, max))}
      type="number"
      inputMode="numeric"
      min={1}
      max={max}
      className="w-32"
    />
  );
}

function PictureChoice({
  id,
  value,
  onChange,
  pictures,
}: {
  id: string;
  value: string;
  onChange: (id: string) => void;
  pictures: WebsitePictureView[];
}) {
  const t = useTranslations('website.editor');
  const locale = useLocale() as Locale;
  const numbers = pictureNumbers(pictures);
  const chosen = pictures.find((p) => p.id === value) ?? null;
  const name = (p: WebsitePictureView) => {
    const caption = pickText(p.caption, locale).text.trim();
    return caption || t('pictureName', { album: p.album.bn, n: numbers.get(p.id) ?? 1 });
  };
  if (pictures.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t('noPictures')}{' '}
        <Link href="/website/gallery" className="text-link underline">
          {t('picture')}
        </Link>
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SelectField
        id={`${id}-picture`}
        label={t('picture')}
        value={chosen ? value : ''}
        onChange={onChange}
        placeholder={t('choosePicture')}
        options={pictures.map((p) => ({ value: p.id, label: name(p) }))}
        className="min-w-56 flex-1"
      />
      {chosen && <Thumb picture={chosen} />}
    </div>
  );
}

/** A small view of a gallery picture (through the OWNER/ADMIN image route, P2-8c.20). */
export function Thumb({ picture, className }: { picture: WebsitePictureView; className?: string }) {
  const url = useAuthedImage(`/website/gallery/${idPart(picture.id)}/image`, picture.image.id);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      width={picture.image.width}
      height={picture.image.height}
      className={cn('bg-muted h-16 w-24 rounded-md object-cover', className)}
    />
  ) : (
    <div aria-hidden className={cn('bg-muted h-16 w-24 rounded-md', className)} />
  );
}
