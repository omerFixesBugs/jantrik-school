'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CHOSEN_REVOKE_REASONS,
  REGISTERED_KINDS,
  REGISTER_STATES,
  formatCount,
  formatDate,
  formatIdentifier,
  toAsciiDigits,
  type DocumentStateValue,
  type IssuedDocumentDetail,
  type IssuedDocumentItem,
  type IssuedDocumentPage,
  type RegisterState,
  type RegisteredDocumentKind,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys, useDocumentError } from '@/lib/documents/api';
import { displayName } from '@/lib/names';

// The issued documents register (sprint 1 P9a, docs/documents.md → The register): search,
// filters, a document's panel with print again, revoke and reissue. OWNER and ADMIN only.

const registerKey = (tenantId: string | undefined) => [...documentKeys.all(tenantId), 'register'];

/** Kinds printed again and corrected through their own pages (sprint 1 P9b). */
const LEAVING_KINDS: ReadonlySet<RegisteredDocumentKind> = new Set(['TC', 'TESTIMONIAL']);
/**
 * Kinds printed again on the register's own print page (one A4 paper each). Marksheets (P9b) are
 * issued anew from the exam's results (with "replace"), not reissued here.
 */
const A4_PAPERS: ReadonlySet<RegisteredDocumentKind> = new Set(['TC', 'TESTIMONIAL', 'MARKSHEET']);

export function StateBadge({ state }: { state: DocumentStateValue }) {
  const t = useTranslations('documents.register');
  const variant =
    state.state === 'VALID' ? 'success' : state.state === 'REVOKED' ? 'destructive' : 'warning';
  return (
    <Badge variant={variant} data-testid="register-state" data-state={state.state}>
      {t(`state.${state.state}`)}
      {state.state === 'NOT_VALID' && ` (${t(`why.${state.why}`)})`}
    </Badge>
  );
}

/** A marksheet whose class's results were published again (or withdrawn) since its issue (P9-O). */
function ChangedBadge() {
  const t = useTranslations('documents.register');
  return (
    <Badge variant="warning" data-testid="register-changed">
      {t('changedSinceIssue')}
    </Badge>
  );
}

function studentName(d: IssuedDocumentItem, locale: Locale): string {
  return displayName(d.nameBn, d.nameEn, locale) || d.student.code;
}

function classAtIssue(d: IssuedDocumentItem, locale: Locale): string {
  return (locale === 'en' ? d.classAtIssue.en : d.classAtIssue.bn) ?? d.classAtIssue.bn ?? '';
}

/** The register page. */
export function RegisterPage() {
  const t = useTranslations('documents.register');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const tenantId = session?.tenant?.id;
  const [kind, setKind] = useState<'' | RegisteredDocumentKind>('');
  const [year, setYear] = useState('');
  const [state, setState] = useState<'' | RegisterState>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const query = useDeferredValue(q.trim());
  const thisYear = new Date().getFullYear();

  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (year) params.set('year', year);
  if (state) params.set('state', state);
  if (query) params.set('q', toAsciiDigits(query));
  params.set('page', String(page));
  const list = useQuery({
    queryKey: [...registerKey(tenantId), params.toString()],
    queryFn: () => client.api<IssuedDocumentPage>(`/documents/issued?${params}`),
    enabled: !!tenantId,
  });
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = !!(kind || year || state || query);
  const reset =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPage(1);
    };

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Link
        href="/documents"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 self-start text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('back')}
      </Link>
      <SectionCard id="register" title={t('title')} hint={t('hint')}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectField
            id="register-kind"
            label={t('kindLabel')}
            value={kind}
            onChange={reset((v: string) => setKind(v as '' | RegisteredDocumentKind))}
            options={[
              { value: '', label: t('kindAll') },
              ...REGISTERED_KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) })),
            ]}
          />
          <SelectField
            id="register-year"
            label={t('issuedOn')}
            value={year}
            onChange={reset(setYear)}
            options={[
              { value: '', label: t('yearAll') },
              ...[0, 1, 2, 3].map((i) => ({
                value: String(thisYear - i),
                label: formatCount(thisYear - i, locale).replace(/[,٬]/g, ''),
              })),
            ]}
          />
          <SelectField
            id="register-state"
            label={t('stateLabel')}
            value={state}
            onChange={reset((v: string) => setState(v as '' | RegisterState))}
            options={[
              { value: '', label: t('stateAll') },
              ...REGISTER_STATES.map((s) => ({ value: s, label: t(`state.${s}`) })),
            ]}
          />
          <TextField
            id="register-search"
            label={t('searchLabel')}
            placeholder={t('search')}
            value={q}
            onChange={reset(setQ)}
            type="search"
            autoComplete="off"
          />
        </div>
        {list.isPending ? (
          <Skeleton className="rounded-card h-48" />
        ) : list.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{explain(list.error)}</AlertDescription>
          </Alert>
        ) : data && data.items.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center" data-testid="register-empty">
            {filtered ? t('empty') : t('emptyAll')}
          </p>
        ) : data ? (
          <>
            <p className="text-muted-foreground text-sm" data-testid="register-total">
              {t('total', { count: formatCount(data.total, locale) })}
            </p>
            <ul className="divide-y rounded-lg border" data-testid="register-list">
              {data.items.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="hover:bg-muted/60 flex min-h-14 w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-start"
                    onClick={() => setOpenId(d.id)}
                    data-testid="register-row"
                    data-serial={d.serial}
                  >
                    <span className="w-32 shrink-0 text-sm font-medium tabular-nums" dir="ltr">
                      {formatIdentifier(d.serial)}
                    </span>
                    <span className="min-w-40 flex-1">
                      <span className="block font-medium">{studentName(d, locale)}</span>
                      <span className="text-muted-foreground block text-sm">
                        {classAtIssue(d, locale)}
                        {' · '}
                        <span dir="ltr">{formatIdentifier(d.student.code)}</span>
                      </span>
                    </span>
                    <span className="text-muted-foreground w-28 text-sm">
                      {formatDate(d.issuedOn, locale)}
                    </span>
                    <span className="text-muted-foreground w-24 text-sm">
                      {t('printsCount', { count: formatCount(d.printCount, locale) })}
                    </span>
                    <StateBadge state={d.state} />
                    {d.changedSinceIssue && <ChangedBadge />}
                  </button>
                </li>
              ))}
            </ul>
            {pages > 1 && (
              <div className="flex items-center justify-between gap-2">
                <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  {t('previous')}
                </Button>
                <span className="text-muted-foreground text-sm">
                  {t('page', {
                    page: formatCount(page, locale),
                    pages: formatCount(pages, locale),
                  })}
                </span>
                <Button
                  variant="outline"
                  disabled={page >= pages}
                  onClick={() => setPage(page + 1)}
                >
                  {t('next')}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </SectionCard>
      {openId && <DocumentPanel id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === null || children === undefined || children === '') return null;
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

/** One document: what was issued, its chain, and the actions. */
function DocumentPanel({
  id,
  onClose,
  onOpen,
}: {
  id: string;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations('documents.register');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const tenantId = session?.tenant?.id;
  const [action, setAction] = useState<'revoke' | 'reissue' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: [...registerKey(tenantId), 'detail', id],
    queryFn: () => client.api<IssuedDocumentDetail>(`/documents/issued/${id}`),
    enabled: !!tenantId,
  });
  const d = detail.data;
  const refresh = () => queryClient.invalidateQueries({ queryKey: registerKey(tenantId) });

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md" data-testid="register-panel">
        <SheetHeader>
          <SheetTitle dir="ltr" className="text-start" data-testid="register-panel-serial">
            {d ? formatIdentifier(d.serial) : ''}
          </SheetTitle>
          <SheetDescription>{d ? t(`kind.${d.kind}`) : ''}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-6">
          {detail.isPending ? (
            <Skeleton className="h-40" />
          ) : detail.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{explain(detail.error)}</AlertDescription>
            </Alert>
          ) : d ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge state={d.state} />
                {d.changedSinceIssue && <ChangedBadge />}
              </div>
              {d.changedSinceIssue && (
                <p className="text-warning text-sm" data-testid="register-changed-hint">
                  {t('changedSinceIssueHint')}
                </p>
              )}
              {notice && (
                <p role="status" className="text-success text-sm" data-testid="register-notice">
                  {notice}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-3">
                <Fact label={t('student')}>{studentName(d, locale)}</Fact>
                <Fact label={t('classAtIssue')}>{classAtIssue(d, locale)}</Fact>
                <Fact label={t('issuedOn')}>{formatDate(d.issuedOn, locale, 'long')}</Fact>
                <Fact label={t('issuedBy')}>
                  {d.issuedBy ? displayName(d.issuedBy.nameBn, d.issuedBy.name, locale) : null}
                </Fact>
                <Fact label={t('prints')}>
                  <span data-testid="register-prints">{formatCount(d.printCount, locale)}</span>
                </Fact>
                <Fact label={t('lastPrinted')}>
                  {d.lastPrintedAt ? formatDate(d.lastPrintedAt, locale) : null}
                </Fact>
                <Fact label={t('revokedOn')}>
                  {d.revokedAt ? formatDate(d.revokedAt, locale) : null}
                </Fact>
                <Fact label={t('revokeReason')}>
                  {d.revokeReason ? t(`reason.${d.revokeReason}`) : null}
                </Fact>
                <Fact label={t('revokeNote')}>{d.revokeNote}</Fact>
              </dl>
              {(d.reissueOf || d.reissuedAs) && (
                <div className="flex flex-col gap-2" data-testid="register-chain">
                  {d.reissueOf && (
                    <ChainLink label={t('reissueOf')} link={d.reissueOf} onOpen={onOpen} />
                  )}
                  {d.reissuedAs && (
                    <ChainLink label={t('reissuedAs')} link={d.reissuedAs} onOpen={onOpen} />
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {(d.kind === 'ID_CARD' || A4_PAPERS.has(d.kind)) && (
                  <Button
                    disabled={d.state.state !== 'VALID'}
                    onClick={() =>
                      router.push(
                        d.kind === 'ID_CARD'
                          ? `/documents/id-cards/print?template=${d.templateId}&student=${d.student.id}&paper=card`
                          : `/documents/register/print?id=${d.id}`,
                      )
                    }
                    data-testid="register-print"
                  >
                    <PrinterIcon aria-hidden />
                    {t('printAgain')}
                  </Button>
                )}
                {d.state.state !== 'REVOKED' && (
                  <>
                    {(d.kind === 'ID_CARD' || LEAVING_KINDS.has(d.kind)) && (
                      <Button
                        variant="outline"
                        onClick={() =>
                          d.kind === 'ID_CARD'
                            ? setAction('reissue')
                            : // TCs and testimonials are corrected through their own forms (P9b).
                              router.push(
                                `/documents/${d.kind === 'TC' ? 'tc' : 'testimonials'}/new?studentId=${d.student.id}&reissue=${d.id}`,
                              )
                        }
                        data-testid="register-reissue"
                      >
                        {t('reissue')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      className="text-destructive"
                      onClick={() => setAction('revoke')}
                      data-testid="register-revoke"
                    >
                      {t('revoke')}
                    </Button>
                  </>
                )}
                <Link
                  href={`/students/${d.student.id}`}
                  className="text-primary-ink inline-flex min-h-(--control-h) items-center text-sm underline"
                >
                  {t('openStudent')}
                </Link>
              </div>
            </>
          ) : null}
        </div>
        {d && action && (
          <RevokeDialog
            doc={d}
            mode={action}
            onClose={() => setAction(null)}
            onDone={async (result) => {
              setAction(null);
              await refresh();
              if (action === 'reissue') {
                setNotice(t('reissued', { serial: result.serial }));
                onOpen(result.id);
              } else {
                setNotice(t('revoked', { serial: d.serial }));
              }
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ChainLink({
  label,
  link,
  onOpen,
}: {
  label: string;
  link: { id: string; serial: string };
  onOpen: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className="hover:bg-muted/60 flex min-h-(--control-h) items-center justify-between gap-3 rounded-lg border px-3 text-sm"
      onClick={() => onOpen(link.id)}
    >
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums" dir="ltr">
        {formatIdentifier(link.serial)}
      </span>
    </button>
  );
}

function RevokeDialog({
  doc,
  mode,
  onClose,
  onDone,
}: {
  doc: IssuedDocumentDetail;
  mode: 'revoke' | 'reissue';
  onClose: () => void;
  onDone: (result: IssuedDocumentDetail) => void | Promise<void>;
}) {
  const t = useTranslations('documents.register');
  const { client } = useAuth();
  const explain = useDocumentError();
  const [reason, setReason] = useState<string>(CHOSEN_REVOKE_REASONS[0]);
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      client.api<IssuedDocumentDetail>(`/documents/issued/${doc.id}/${mode}`, {
        method: 'POST',
        json: { reason, ...(note.trim() ? { note: note.trim() } : {}) },
      }),
    onSuccess: onDone,
  });
  const serial = formatIdentifier(doc.serial);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="register-dialog">
        <DialogHeader>
          <DialogTitle>
            {mode === 'revoke' ? t('revokeTitle', { serial }) : t('reissueTitle', { serial })}
          </DialogTitle>
          <DialogDescription>
            {mode === 'revoke' ? t('revokeBody') : t('reissueBody')}
          </DialogDescription>
        </DialogHeader>
        <SelectField
          id="register-reason"
          label={t('reasonLabel')}
          value={reason}
          onChange={setReason}
          options={CHOSEN_REVOKE_REASONS.map((r) => ({ value: r, label: t(`reason.${r}`) }))}
        />
        <TextField
          id="register-note"
          label={t('noteLabel')}
          value={note}
          onChange={setNote}
          maxLength={500}
        />
        {save.isError && <p className="text-destructive text-sm">{explain(save.error)}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant={mode === 'revoke' ? 'destructive' : 'default'}
            disabled={save.isPending}
            onClick={() => save.mutate()}
            data-testid="register-confirm"
          >
            {mode === 'revoke' ? t('confirmRevoke') : t('confirmReissue')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The student page's "Documents" card (OWNER/ADMIN): this student's issued documents. */
export function StudentDocumentsCard({ studentId }: { studentId: string }) {
  const t = useTranslations('documents.register');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const list = useQuery({
    queryKey: [...registerKey(tenantId), 'student', studentId],
    queryFn: () =>
      client.api<IssuedDocumentPage>(`/documents/issued?studentId=${studentId}&page=1`),
    enabled: !!tenantId,
  });
  return (
    <SectionCard id="profile-documents" title={t('studentCard.title')}>
      {list.isPending ? (
        <Skeleton className="h-16" />
      ) : !list.data || list.data.items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('studentCard.empty')}</p>
      ) : (
        <ul className="divide-y" data-testid="profile-documents-list">
          {list.data.items.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="text-sm font-medium tabular-nums" dir="ltr">
                {formatIdentifier(d.serial)}
              </span>
              <span className="text-muted-foreground text-sm">{t(`kind.${d.kind}`)}</span>
              <span className="text-muted-foreground text-sm">
                {formatDate(d.issuedOn, locale)}
              </span>
              <StateBadge state={d.state} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-3">
        <Link
          href="/documents/id-cards"
          className="text-primary-ink inline-flex min-h-(--control-h) items-center text-sm underline"
        >
          {t('studentCard.idCards')}
        </Link>
        <Link
          href="/documents/register"
          className="text-primary-ink inline-flex min-h-(--control-h) items-center text-sm underline"
        >
          {t('studentCard.all')}
        </Link>
        <Link
          href={`/documents/tc/new?studentId=${studentId}`}
          className="text-primary-ink inline-flex min-h-(--control-h) items-center text-sm underline"
          data-testid="profile-issue-tc"
        >
          {t('studentCard.issueTc')}
        </Link>
        <Link
          href={`/documents/testimonials/new?studentId=${studentId}`}
          className="text-primary-ink inline-flex min-h-(--control-h) items-center text-sm underline"
          data-testid="profile-issue-testimonial"
        >
          {t('studentCard.issueTestimonial')}
        </Link>
      </div>
    </SectionCard>
  );
}
