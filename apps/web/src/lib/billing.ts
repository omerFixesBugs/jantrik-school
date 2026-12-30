'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BillingClaim,
  BillingClaimInput,
  BillingSubscribeResult,
  BillingSubscriptionInput,
  BillingView,
} from '@jantrik/shared';
import { useAuth } from '@/lib/auth/auth-provider';

// The owner's /billing (self-serve step 5a, SS-5a.11): its requests; the bKash claim (step 5b).

const billingKey = (tenantId: string | undefined) => ['billing', tenantId];

/** GET /billing (OWNER). */
export function useBilling(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: billingKey(session?.tenant?.id),
    queryFn: () => client.api<BillingView>('/billing'),
    enabled: enabled && Boolean(session?.tenant),
  });
}

/**
 * PUT /billing/subscription (OWNER). After it, or after a refusal (a version moved, the state
 * changed), the page, the modules (the sidebar, the gates) and the trial are read again; the
 * mutation stays pending until they are.
 */
export function useSubscribe() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BillingSubscriptionInput) =>
      client.api<BillingSubscribeResult>('/billing/subscription', { method: 'PUT', json: body }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: billingKey(session?.tenant?.id) }),
        queryClient.invalidateQueries({ queryKey: ['me-context'] }),
        queryClient.invalidateQueries({ queryKey: ['plan-trial'] }),
      ]),
  });
}

/**
 * POST /billing/claims (OWNER, self-serve step 5b, SS-5b.3): the bKash payment of an open invoice,
 * for a platform admin to check. After it, or after a refusal (a claim waiting, the invoice paid
 * meanwhile), the page is read again.
 */
export function useClaim() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: BillingClaimInput) =>
      client.api<BillingClaim>('/billing/claims', { method: 'POST', json: body }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: billingKey(session?.tenant?.id) }),
  });
}
