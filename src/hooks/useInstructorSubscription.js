import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { deriveLegacySubscriptionState } from '@/lib/subscriptionState';
import { UNIFIED_ENTITLEMENT_ENABLED } from '@/lib/entitlementFlag';

/**
 * The instructor's subscription state, as one of:
 *   loading | unavailable | none | expired | valid
 *
 * Once UNIFIED_ENTITLEMENT_ENABLED is on, the server entitlement resolver is the
 * single access decision and this hook is the only place the app reads it. While
 * it is off the hook keeps reading the subscription record so existing screens
 * behave exactly as before, and an elapsed trial no longer counts as access.
 *
 * Rules that hold in both modes:
 *  - a failed verification is never reported as expired or nonexistent, only as
 *    unavailable;
 *  - an entitlement payload is only used when the server attributes it to the
 *    account asking for it, so one account can never see another's state;
 *  - verified access stops at its own verified end date, even when the screen
 *    stays open, because the hook re-evaluates when that moment passes.
 */

const BILLING_ISSUE_STATUSES = ['billing_retry', 'past_due', 'on_hold', 'unpaid'];
const GRACE_STATUSES = ['billing_grace_period', 'in_grace_period', 'grace'];

function endsAfter(value, nowMs) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > nowMs;
}

/** The richest state the verified entitlement can honestly describe. */
function phaseFromEntitlement(entitlement) {
  const subscriptions = Array.isArray(entitlement?.subscriptions) ? entitlement.subscriptions : [];
  const winner = subscriptions.find((entry) => entry?.grantsAccess) ?? null;

  if (winner) {
    if (GRACE_STATUSES.includes(winner.status)) return 'grace';
    if (winner.trial) return 'trial';
    if (winner.cancellationScheduled) return 'cancelling';
    return 'active';
  }

  const statuses = subscriptions.map((entry) => entry?.status).filter(Boolean);
  if (statuses.some((status) => BILLING_ISSUE_STATUSES.includes(status))) return 'billing_issue';
  if (statuses.some((status) => GRACE_STATUSES.includes(status))) return 'grace';
  if (entitlement?.state === 'expired') return 'expired';
  return 'none';
}

/** The same states, read from the single local subscription record. */
function phaseFromLegacy(subscription, legacy) {
  const status = typeof subscription?.status === 'string' ? subscription.status : '';

  if (!status || status === 'none') return legacy.state === 'expired' ? 'expired' : 'none';
  if (status === 'trialing') return legacy.trialEnded ? 'expired' : 'trial';
  if (status === 'active') {
    return subscription.cancelAtPeriodEnd === true ? 'cancelling' : 'active';
  }
  if (GRACE_STATUSES.includes(status)) return 'grace';
  if (BILLING_ISSUE_STATUSES.includes(status)) return 'billing_issue';
  return 'expired';
}

export function useInstructorSubscription(userId, options = {}) {
  // A caller that needs the server verdict for display (native purchase
  // confirmation, post-checkout verification) asks for it explicitly, without
  // turning the unified flag on for access decisions.
  const includeEntitlement = options.includeEntitlement === true;

  const [, setTick] = useState(0);
  const lastVerified = useRef(null);

  const subscriptionQuery = useQuery({
    queryKey: ['instructorSubscription', userId],
    queryFn: async () => {
      const subs = await base44.entities.UserSubscription.filter({ userId });
      return subs[0] || null;
    },
    enabled: !!userId
  });

  const entitlementRequested = !!userId && (UNIFIED_ENTITLEMENT_ENABLED || includeEntitlement);

  const entitlementQuery = useQuery({
    queryKey: ['instructorEntitlement', userId],
    queryFn: async () => {
      const res = await base44.functions.invoke('getInstructorEntitlement', {});
      const data = res?.data ?? null;
      // Scoped to this account only: a payload naming a different user is refused.
      return data && data.userId === userId ? data : null;
    },
    enabled: entitlementRequested,
    staleTime: 60 * 1000,
    retry: false
  });

  const verified = entitlementQuery.data && entitlementQuery.data.userId === userId
    ? entitlementQuery.data
    : null;

  useEffect(() => {
    if (verified) lastVerified.current = { userId, entitlement: verified };
  }, [verified, userId]);

  // The last verdict this account actually received. It is the only thing that
  // may carry access through a verification outage, and only until it expires.
  const cached = lastVerified.current && lastVerified.current.userId === userId
    ? lastVerified.current.entitlement
    : null;

  const nowMs = Date.now();
  const cachedStillPaid = !!cached && cached.state === 'valid' && endsAfter(cached.endsAt, nowMs);

  const effectiveState = (() => {
    if (!verified) return null;
    if (verified.state === 'valid') return endsAfter(verified.endsAt, nowMs) ? 'valid' : 'expired';
    return verified.state;
  })();

  // Re-render the moment verified access runs out, so a screen left open cannot
  // keep showing access the account no longer has.
  const watchEnd = verified?.state === 'valid' ? verified.endsAt : (cachedStillPaid ? cached.endsAt : null);

  useEffect(() => {
    if (!watchEnd) return undefined;
    const remaining = Date.parse(watchEnd) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return undefined;
    const timer = setTimeout(() => setTick((value) => value + 1), Math.min(remaining + 500, 2147483647));
    return () => clearTimeout(timer);
  }, [watchEnd]);

  const { refetch: refetchEntitlement } = entitlementQuery;

  // Coming back to the app is the moment a purchase or store change is most
  // likely to have landed, so the verdict is re-read then.
  useEffect(() => {
    if (!entitlementRequested) return undefined;

    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      refetchEntitlement();
    };

    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);

    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [entitlementRequested, refetchEntitlement]);

  const legacy = deriveLegacySubscriptionState(subscriptionQuery.data ?? null);

  let status;
  let isDegraded = false;

  if (UNIFIED_ENTITLEMENT_ENABLED) {
    if (!userId || entitlementQuery.isLoading) {
      status = 'loading';
    } else if (entitlementQuery.isError) {
      // Verification is temporarily unavailable. Access is preserved only from
      // the last verified verdict, and only until its own verified end date.
      status = cachedStillPaid ? 'valid' : 'unavailable';
      isDegraded = true;
    } else if (!verified) {
      status = 'unavailable';
    } else {
      status = effectiveState;
    }
  } else if (!userId || subscriptionQuery.isLoading) {
    status = 'loading';
  } else if (subscriptionQuery.isError) {
    status = 'unavailable';
  } else {
    status = legacy.state;
  }

  const verifiedPhase = verified ? phaseFromEntitlement(verified) : null;
  const legacyPhase = phaseFromLegacy(subscriptionQuery.data ?? null, legacy);

  let phase;
  if (status === 'loading') {
    phase = 'loading';
  } else if (status === 'unavailable') {
    phase = 'unavailable';
  } else if (UNIFIED_ENTITLEMENT_ENABLED) {
    phase = verifiedPhase ?? legacyPhase;
  } else {
    // With the unified flag off, a verified verdict may only ever describe more
    // access than the local record, never less: the record still governs access.
    const legacyIsEmpty = legacyPhase === 'none' || legacyPhase === 'expired';
    const verifiedIsLive = verifiedPhase && verifiedPhase !== 'none' && verifiedPhase !== 'expired';
    phase = legacyIsEmpty && verifiedIsLive ? verifiedPhase : legacyPhase;
  }

  const hasVerifiedAccess = !!verified && effectiveState === 'valid';
  const hasValidSub = status === 'valid';

  const refetch = useCallback(async () => {
    const [, entitlement] = await Promise.all([
      subscriptionQuery.refetch(),
      entitlementRequested ? entitlementQuery.refetch() : Promise.resolve(null)
    ]);
    return entitlement?.data ?? null;
  }, [subscriptionQuery.refetch, entitlementQuery.refetch, entitlementRequested]);

  return {
    // Existing fields, unchanged for current consumers.
    hasValidSub,
    hasEntitledAccess: status === 'valid' || status === 'grace',
    isLoading: status === 'loading',
    isUnavailable: status === 'unavailable',
    isDegraded,
    status,
    trialEnded: legacy.trialEnded,
    subscription: subscriptionQuery.data ?? null,
    entitlement: verified,

    // Added for the subscription interfaces.
    phase,
    hasVerifiedAccess,
    serverState: verified?.state ?? null,
    provider: verified?.provider
      ?? subscriptionQuery.data?.provider
      ?? (subscriptionQuery.data ? 'stripe' : null),
    billingPeriod: verified?.billingPeriod ?? subscriptionQuery.data?.billingPeriod ?? null,
    endsAt: verified?.endsAt
      ?? subscriptionQuery.data?.entitlementEndAt
      ?? subscriptionQuery.data?.currentPeriodEndAt
      ?? null,
    cancellationScheduled: verified
      ? verified.cancellationScheduled === true
      : subscriptionQuery.data?.cancelAtPeriodEnd === true,
    isTrial: phase === 'trial',
    trialEndsAt: verified?.trialEndsAt ?? subscriptionQuery.data?.trialEndAt ?? null,
    refetch
  };
}