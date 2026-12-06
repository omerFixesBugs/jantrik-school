'use client';

import { VOUCHER_TYPES, type VoucherType } from '@jantrik/shared';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { AccountsTabs, NotStarted, useAccountsError, useSetup } from '@/components/accounts/kit';
import { VoucherForm } from '@/components/accounts/voucher-form';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';

/** A voucher by hand (OWNER, ADMIN, ACCOUNTANT). `?type=` picks the type (a receipt by default). */
export default function NewVoucherPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Suspense>
          <NewVoucher />
        </Suspense>
      </div>
    </PageGate>
  );
}

function NewVoucher() {
  const tCommon = useTranslations('accounts.common');
  const describe = useAccountsError();
  const params = useSearchParams();
  const setup = useSetup();
  const asked = params.get('type') as VoucherType | null;
  const type: VoucherType = asked && VOUCHER_TYPES.includes(asked) ? asked : 'RECEIPT';
  if (setup.isPending) return <Skeleton className="h-96 w-full max-w-3xl" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  if (!setup.data.settings) return <NotStarted />;
  return <VoucherForm key={type} setup={setup.data} initialType={type} />;
}
