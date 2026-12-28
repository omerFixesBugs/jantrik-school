'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  WEBSITE_POST_DATES,
  formatCount,
  isIsoDate,
  isPlainText,
  formatDate,
  noticeCopyRefusal,
  pickText,
  todayIn,
  type BiText,
  type NoticeManageItem,
  type WebsitePostView,
} from '@jantrik/shared';
import { CopyIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, TextField, ToggleField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog, FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  BackLink,
  BiField,
  NotPublicNotice,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
} from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useMeContext } from '@/lib/hooks';

/**
 * The website's notices (phase 2 item 8c): written here, or copied from the notice board (text
 * only, P2-8c.17). They show only on the website; the notice board is separate.
 */
export default function WebsitePostsPage() {
  return (
    <PageGate page="website">
      <Posts />
    </PageGate>
  );
}

function Posts() {
  const t = useTranslations('website.posts');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const posts = useWebsiteQuery<WebsitePostView[]>('/website/posts');
  // Copying from the notice board needs NOTICES (SS-2a.6): without it, no button.
  const noticesOn = useMeContext().data?.modules.includes('NOTICES') ?? false;
  const [editing, setEditing] = useState<WebsitePostView | 'new' | null>(null);
  const [copying, setCopying] = useState(false);
  const [deleting, setDeleting] = useState<WebsitePostView | null>(null);
  const remove = useMutation({
    mutationFn: (p: WebsitePostView) =>
      client.api<void>(`/website/posts/${idPart(p.id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('deleted'));
      setDeleting(null);
      refresh();
    },
    onError: (e) => toast.error(describe(e)),
  });
  const list = posts.data ?? [];
  const full = list.length >= WEBSITE_LIMITS.posts;
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      <NotPublicNotice />
      <SectionCard
        id="website-posts"
        title={t('count', {
          count: formatCount(list.length, locale),
          max: formatCount(WEBSITE_LIMITS.posts, locale),
        })}
        hint={t('hint')}
        actions={
          <div className="flex flex-wrap gap-2">
            {noticesOn && (
              <Button
                variant="outline"
                onClick={() => setCopying(true)}
                disabled={full}
                data-testid="website-post-copy"
              >
                <CopyIcon aria-hidden />
                {t('copy')}
              </Button>
            )}
            <Button
              onClick={() => setEditing('new')}
              disabled={full}
              data-testid="website-post-new"
            >
              <PlusIcon aria-hidden />
              {t('new')}
            </Button>
          </div>
        }
      >
        {posts.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(posts.error)}
          </p>
        ) : !posts.data ? (
          <Skeleton className="h-40" />
        ) : list.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('empty')}</p>
        ) : (
          <ul className="divide-y" data-testid="website-post-list">
            {list.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="font-medium break-words">{pickText(p.title, locale).text}</span>
                  <span className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
                    {formatDate(p.postedOn, locale, 'medium')}
                    {p.pinned && <Pill tone="warning">{t('pinned')}</Pill>}
                    {p.noticeId && <Pill tone="info">{t('fromNotice')}</Pill>}
                  </span>
                </div>
                <div className="flex gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`${tc('edit')}: ${pickText(p.title, locale).text}`}
                    onClick={() => setEditing(p)}
                  >
                    <PencilIcon aria-hidden />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`${tc('delete')}: ${pickText(p.title, locale).text}`}
                    onClick={() => setDeleting(p)}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      {editing && (
        <PostDialog
          key={editing === 'new' ? 'new' : editing.updatedAt}
          post={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {copying && noticesOn && <CopyDialog posts={list} onClose={() => setCopying(false)} />}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('deleteTitle')}
        body={t('deleteBody')}
        confirmLabel={tc('delete')}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </div>
  );
}

function PostDialog({ post, onClose }: { post: WebsitePostView | null; onClose: () => void }) {
  const t = useTranslations('website.posts');
  const tc = useTranslations('website.common');
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const [title, setTitle] = useState<BiText>(post?.title ?? { bn: '', en: '' });
  const [body, setBody] = useState<BiText>(post?.body ?? { bn: '', en: '' });
  const [postedOn, setPostedOn] = useState(post?.postedOn ?? todayIn('Asia/Dhaka'));
  const [pinned, setPinned] = useState(post?.pinned ?? false);
  const [tried, setTried] = useState(false);
  const input = { title, body, postedOn, pinned };
  // The schema's rules, without zod in the browser (the API checks again).
  const dateOk =
    isIsoDate(postedOn) && postedOn >= WEBSITE_POST_DATES.min && postedOn <= WEBSITE_POST_DATES.max;
  const valid =
    /\S/u.test(title.bn) &&
    /\S/u.test(body.bn) &&
    [title.bn, title.en].every((v) => isPlainText(v, false)) &&
    [body.bn, body.en].every((v) => isPlainText(v.replace(/\r\n?/g, '\n'), true)) &&
    dateOk;
  const save = useMutation({
    mutationFn: () =>
      post
        ? client.api<WebsitePostView>(`/website/posts/${idPart(post.id)}`, {
            method: 'PATCH',
            json: { ...input, updatedAt: post.updatedAt },
          })
        : client.api<WebsitePostView>('/website/posts', { method: 'POST', json: input }),
    onSuccess: () => {
      toast.success(post ? t('saved') : t('created'));
      refresh();
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={post ? t('editTitle') : t('newTitle')}
      submitLabel={post ? tc('save') : t('create')}
      pending={save.isPending}
      noValidate
      testId="website-post-dialog"
      onSubmit={() => {
        setTried(true);
        if (valid) save.mutate();
      }}
    >
      <BiField
        id="website-post-title"
        label={t('titleField')}
        value={title}
        onChange={setTitle}
        maxLength={WEBSITE_LIMITS.postTitle}
        error={tried && !valid && !title.bn.trim() ? t('needTitle') : null}
      />
      <BiField
        id="website-post-body"
        label={t('bodyField')}
        value={body}
        onChange={setBody}
        maxLength={WEBSITE_LIMITS.postBody}
        multiline
        error={tried && !valid && !body.bn.trim() ? t('needTitle') : null}
      />
      <TextField
        id="website-post-date"
        label={t('date')}
        type="date"
        value={postedOn}
        onChange={setPostedOn}
        min={WEBSITE_POST_DATES.min}
        max={WEBSITE_POST_DATES.max}
        error={tried && !dateOk ? t('dateProblem') : null}
        required
      />
      <ToggleField
        id="website-post-pinned"
        checked={pinned}
        onChange={setPinned}
        label={t('pinned')}
        hint={t('pinnedHint')}
      />
    </FormDialog>
  );
}

function CopyDialog({ posts, onClose }: { posts: WebsitePostView[]; onClose: () => void }) {
  const t = useTranslations('website.posts');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const notices = useWebsiteQuery<NoticeManageItem[]>('/notices/manage');
  const copied = new Set(posts.map((p) => p.noticeId).filter(Boolean));
  const copy = useMutation({
    mutationFn: (n: NoticeManageItem) =>
      client.api<WebsitePostView>(`/website/posts/from-notice/${idPart(n.id)}`, {
        method: 'POST',
      }),
    onSuccess: () => {
      toast.success(t('copyDone'));
      refresh();
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  // Only what may go on the public website (P2-8c.17): published, for everyone or all guardians.
  const list = (notices.data ?? []).filter((n) => noticeCopyRefusal(n) === null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="website-copy-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('copyTitle')}</DialogTitle>
          <DialogDescription>{t('copyHint')}</DialogDescription>
          <p className="text-muted-foreground text-sm">{t('copyRule')}</p>
        </DialogHeader>
        {notices.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(notices.error)}
          </p>
        ) : !notices.data ? (
          <Skeleton className="h-40" />
        ) : list.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noNoticesToCopy')}</p>
        ) : (
          <ul className="divide-y">
            {list.map((n) => (
              <li key={n.id} className="flex items-center justify-between gap-3 py-2">
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium break-words">{n.title}</span>
                  <span className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
                    {formatDate(n.publishAt ?? n.createdAt, locale, 'medium')}
                  </span>
                </div>
                {copied.has(n.id) ? (
                  <Pill tone="success">{t('copied')}</Pill>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={copy.isPending}
                    onClick={() => copy.mutate(n)}
                    data-testid={`website-copy-${n.id}`}
                  >
                    {t('copyOne')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
