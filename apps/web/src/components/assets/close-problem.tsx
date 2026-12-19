'use client';

import { useMutation } from '@tanstack/react-query';
import { ASSET_LIMITS, type AssetDetail } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextArea, useAssetsError, useAssetsRefresh } from '@/components/assets/kit';
import { FormDialog } from '@/components/setup/setup-kit';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

/** Close an open problem (OWNER/ADMIN, P2-6.6) with what was done; the log gets RESOLVED. */
export function CloseProblem({
  problem,
  onClose,
}: {
  problem: { id: string; note: string | null };
  onClose: () => void;
}) {
  const t = useTranslations('assets.asset');
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const close = useMutation({
    mutationFn: () =>
      client.api<AssetDetail>(`/assets/problems/${idPart(problem.id)}/close`, {
        method: 'POST',
        json: { note: note.trim() },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('problemClosed'));
      onClose();
    },
    onError: (e) => {
      toast.error(describe(e));
      refresh();
    },
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('closeProblem')}
      description={problem.note ?? undefined}
      submitLabel={t('closeProblem')}
      pending={close.isPending}
      testId="close-problem-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (note.trim()) close.mutate();
      }}
    >
      <TextArea
        id="close-note"
        label={t('whatWasDone')}
        value={note}
        onChange={setNote}
        maxLength={ASSET_LIMITS.logNote}
        error={touched && !note.trim() ? t('required') : null}
        required
        autoFocus
      />
    </FormDialog>
  );
}
