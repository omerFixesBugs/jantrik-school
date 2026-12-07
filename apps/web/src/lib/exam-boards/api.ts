'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';

// Board registration's API calls (build program item 7, docs/plans/board-registration.md).

/** GET a board registration path, cached per institute; `null` waits. */
export function useBoardQuery<T>(path: string | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['exam-boards', session?.tenant?.id, path],
    queryFn: () => client.api<T>(path!),
    enabled: path !== null,
  });
}

/** The API's refusals in the office's words. */
export function useBoardError() {
  const t = useTranslations('exams.boards.errors');
  const describe = useErrorMessage();
  return (e: unknown): string => {
    if (e instanceof ApiError) {
      const known: Record<string, string> = {
        DUPLICATE: t('duplicate'),
        IN_USE: t('inUse'),
        REFERENCE_CONFLICT: t('inUse'),
        LIST_FINAL: t('listFinal'),
        YEAR_FINAL: t('yearFinal'),
        LIST_CHANGED: t('listChanged'),
        LIST_FULL: t('listFull'),
        EMPTY_LIST: t('emptyList'),
        ALREADY_REGISTERED: t('alreadyRegistered'),
        NOT_ACTIVE: t('notActive'),
        INACTIVE: t('inactive'),
      };
      if (e.code && known[e.code]) return known[e.code]!;
      if (e.status === 404) return t('notFound');
      if (e.status === 403) return t('forbidden');
      if (e.status === 400 || e.status === 422) return t('checkForm');
    }
    return describe(e);
  };
}

/** A write with the standard toasts; every board registration query is refreshed after it. */
export function useBoardMutation<I, O = unknown>(
  fn: (input: I) => Promise<O>,
  opts: { success?: string; onSuccess?: (out: O, input: I) => void } = {},
) {
  const queryClient = useQueryClient();
  const message = useBoardError();
  return useMutation({
    mutationFn: fn,
    onSuccess: (out, input) => {
      void queryClient.invalidateQueries({ queryKey: ['exam-boards'] });
      if (opts.success) toast.success(opts.success);
      opts.onSuccess?.(out, input);
    },
    onError: (e) => toast.error(message(e)),
  });
}
