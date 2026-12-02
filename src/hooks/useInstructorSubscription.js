import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { deriveLegacySubscriptionState } from '@/lib/subscriptionState';
import { UNIFIED_ENTITLEMENT_ENABLED } from '@/lib/entitlementFlag';

/**
 * Reports the instructor's subscription state as one of:
 *   loading | unavailable | none | expired | valid
 *
 * Once UNIFIED_ENTITLEMENT_ENABLED is on, the server entitlement resolver is the
 * single access decision and this hook is the only place the app reads it. While
 * it is off the hook keeps reading the subscription record so existing screens
 * behave exactly as before, and an elapsed trial no longer counts as access.
 *
 * Two rules hold in both modes:
 *  - a failed verification is never reported as expired or nonexistent, only as
 *    unavailable;
 *  - an entitlement payload is only used when the server attributes it to the
 *    account asking for it, so one account can never see another's state.
 */

function endsAfter(value, nowMs) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > nowMs;
}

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

  // Scoped to this account only: a payload naming a different user is refused.
  const verified = entitlement && entitlement.userId === userId ? entitlement : null;

  let status;
  let isDegraded = false;

  if (UNIFIED_ENTITLEMENT_ENABLED) {
    if (!userId || isEntitlementLoading) {
      status = 'loading';
    } else if (isEntitlementError) {
      // Verification is temporarily unavailable. Access is preserved only from
      // the last verified verdict, and only until its own verified end date.
      const stillPaid = verified?.state === 'valid' && endsAfter(verified.endsAt, Date.now());
      status = stillPaid ? 'valid' : 'unavailable';
      isDegraded = true;
    } else if (!verified) {
      status = 'unavailable';
    } else {
      status = verified.state;
    }
  } else {
    if (!userId || isSubscriptionLoading) status = 'loading';
    else if (isSubscriptionError) status = 'unavailable';
    else status = legacy.state;
  }

  return {
    hasValidSub: status === 'valid',
    // Display convenience: the pre-unified client treated a local grace flag as
    // still having a plan, so screens keep that behaviour while the flag is off.
    hasEntitledAccess: status === 'valid' || status === 'grace',
    isLoading: status === 'loading',
    isUnavailable: status === 'unavailable',
    isDegraded,
    status,
    trialEnded: legacy.trialEnded,
    subscription,
    entitlement: verified
  };
}