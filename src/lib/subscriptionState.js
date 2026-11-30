/**
 * Client-side reading of a single UserSubscription record.
 *
 * This mirrors the rules the app used before the unified resolver: it is only a
 * display and gating convenience. The authoritative decision is the server
 * entitlement resolver (base44/shared/entitlement.ts).
 *
 * The one rule that changed here: a trial whose end date has passed is no
 * longer treated as active. Access needs a trial or period that is still
 * running, and a missing date never stands in for one.
 */
export function deriveLegacySubscriptionState(subscription, nowMs = Date.now()) {
  if (!subscription) return { state: 'none', endsAt: null, trialEnded: false };

  const status = typeof subscription.status === 'string' ? subscription.status : '';

  if (status === 'trialing') {
    const end = Date.parse(subscription.trialEndAt);
    if (!Number.isFinite(end)) return { state: 'expired', endsAt: null, trialEnded: false };
    const endsAt = new Date(end).toISOString();
    return end > nowMs
      ? { state: 'valid', endsAt, trialEnded: false }
      : { state: 'expired', endsAt, trialEnded: true };
  }

  if (status === 'active') {
    return { state: 'valid', endsAt: subscription.currentPeriodEndAt || null, trialEnded: false };
  }

  // Grace still reads as a plan on the client so no instructor loses access
  // before the server resolver takes over.
  if (status === 'grace') {
    return { state: 'grace', endsAt: subscription.graceEndAt || null, trialEnded: false };
  }

  if (!status || status === 'none') return { state: 'none', endsAt: null, trialEnded: false };

  return {
    state: 'expired',
    endsAt: subscription.currentPeriodEndAt || subscription.cancelledAt || null,
    trialEnded: false
  };
}