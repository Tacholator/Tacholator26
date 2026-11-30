import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { deriveLegacySubscriptionState } from '@/lib/subscriptionState';
import { UNIFIED_ENTITLEMENT_ENABLED } from '@/lib/entitlementFlag';

/**
 * Reports the instructor's subscription state as one of:
 *   loading | unavailable | none | expired | valid
 *
 * The unified server entitlement is wired in but stays switched off until the
 * existing records are reconciled and migrated. While it is off the hook reads
 * the subscription record, and an elapsed trial no longer counts as access.
 */
export function useInstructorSubscription(userId) {
  const { data: subscription = null, isLoading: isSubscriptionLoading, isError: isSubscriptionError } = useQuery({
    queryKey: ['instructorSubscription', userId],
    queryFn: async () => {
      const subs = await base44.entities.UserSubscription.filter({ userId });
      return subs[0] || null;
    },
    enabled: !!userId
  });

  const { data: entitlement = null, isLoading: isEntitlementLoading, isError: isEntitlementError } = useQuery({
    queryKey: ['instructorEntitlement', userId],
    queryFn: async () => (await base44.functions.invoke('getInstructorEntitlement', {})).data,
    enabled: !!userId && UNIFIED_ENTITLEMENT_ENABLED,
    staleTime: 60 * 1000,
    retry: false
  });

  const legacy = deriveLegacySubscriptionState(subscription);

  let status;
  if (UNIFIED_ENTITLEMENT_ENABLED) {
    if (!userId || isEntitlementLoading) status = 'loading';
    else if (isEntitlementError || !entitlement) status = 'unavailable';
    else status = entitlement.state;
  } else {
    if (!userId || isSubscriptionLoading) status = 'loading';
    else if (isSubscriptionError) status = 'unavailable';
    else status = legacy.state;
  }

  return {
    hasValidSub: status === 'valid',
    isLoading: status === 'loading',
    isUnavailable: status === 'unavailable',
    status,
    trialEnded: legacy.trialEnded,
    subscription,
    entitlement
  };
}