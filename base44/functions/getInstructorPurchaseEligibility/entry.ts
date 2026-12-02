import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import { resolveEntitlement } from '../../shared/entitlement.ts';
import {
  buildStripeProviderFields,
  buildSubscriptionState,
  resolveProItem,
  resolveStripeEnvironment
} from '../../shared/subscriptionSync.ts';
import { isBlockingLocalStatus, isBlockingStripeStatus } from '../../shared/instructorSubscription.ts';
import { verifyUserSubscriptions } from '../../shared/revenueCat.ts';

/**
 * Read-only Instructor Pro purchase eligibility.
 *
 * One server-side answer for both the Stripe web checkout and the RevenueCat
 * native flows, so a second subscription cannot be bought while one already
 * exists. It never writes, never starts a purchase and never touches provider
 * configuration.
 *
 * Rules:
 *  - the account is the authenticated session, never a client-supplied id;
 *  - current provider state is read for Stripe and RevenueCat, and local records
 *    are only used to locate the provider objects, never as the verdict;
 *  - access is decided by the shared entitlement resolver, the same one the app
 *    uses everywhere else, so both paths cannot disagree;
 *  - sandbox state never blocks a production purchase;
 *  - a verification that could not complete fails closed, and is reported as
 *    retryable rather than as "no subscription".
 */

const STRIPE_API_VERSION = '2024-11-20.acacia';
const PROVIDER_TIMEOUT_MS = 8000;
const MAX_SUBSCRIPTIONS = 20;

/**
 * RevenueCat statuses that mean a purchase is live or unresolved. Anything not
 * listed here (expired, canceled, revoked) no longer risks duplicate billing.
 */
const RC_BLOCKING_PROVIDER_STATUSES = new Set([
  'active',
  'trialing',
  'billing_grace_period',
  'in_grace_period',
  'billing_retry',
  'in_billing_retry',
  'on_hold',
  'paused',
  'pending'
]);

const MESSAGES = {
  existing_subscription: 'You already have an Instructor Pro subscription. Manage it instead of starting another.',
  billing_issue: 'Your existing subscription has an unresolved billing issue. Please update your payment method before starting a new one.',
  pending_purchase: 'A purchase is already in progress. Please finish or cancel it before starting another.',
  verification_unavailable: 'We could not confirm your subscription status just now. Please try again shortly.',
  eligible: 'No existing subscription was found. You can start a new purchase.'
};

function noResult() {
  return { verification: 'unavailable', subscriptions: [], blocking: [] };
}

/**
 * Verified production Stripe state for this instructor. Local records only
 * supply the customer and any tracked subscription ids to look up.
 */
async function checkStripe({ user, records, nowIso }) {
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key) return noResult();

  const stripe = new Stripe(key, {
    apiVersion: STRIPE_API_VERSION,
    timeout: PROVIDER_TIMEOUT_MS,
    maxNetworkRetries: 1
  });

  let customerId = records.find((r) => r.stripeCustomerId)?.stripeCustomerId || null;
  if (!customerId && user.email) {
    try {
      const existing = await stripe.customers.list({ email: user.email, limit: 10 });
      const match = existing.data.find((c) => !c.deleted && c.metadata?.userId === user.id);
      customerId = match?.id || null;
    } catch {
      return noResult();
    }
  }

  const raw = [];
  let readFailed = false;

  if (customerId) {
    try {
      const list = await stripe.subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: MAX_SUBSCRIPTIONS
      });
      raw.push(...list.data);
    } catch {
      readFailed = true;
    }
  }

  // Tracked subscriptions that the customer listing did not return.
  const trackedIds = [...new Set(records.map((r) => r.stripeSubscriptionId).filter(Boolean))];
  for (const id of trackedIds) {
    if (raw.some((s) => s.id === id)) continue;
    try {
      const tracked = await stripe.subscriptions.retrieve(id);
      if (tracked) raw.push(tracked);
    } catch (error) {
      // A subscription the provider no longer holds is a confirmed absence.
      if (error?.code !== 'resource_missing') readFailed = true;
    }
  }

  const subscriptions = [];
  const blocking = [];

  for (const sub of raw) {
    if (!resolveProItem(sub)) continue;
    // Sandbox state must never block a production purchase.
    if (resolveStripeEnvironment(sub) !== 'production') continue;

    const state = buildSubscriptionState(sub);
    const fields = buildStripeProviderFields(sub, { verifiedAt: nowIso });

    subscriptions.push({
      id: `stripe:${fields.providerSubscriptionId}`,
      userId: user.id,
      status: state.status,
      billingPeriod: state.billingPeriod,
      currentPeriodEndAt: state.periodEnd,
      trialEndAt: state.trialEnd,
      cancelAtPeriodEnd: state.cancelAtPeriodEnd,
      ...fields
    });

    if (isBlockingStripeStatus(sub.status)) {
      blocking.push({
        provider: 'stripe',
        providerStatus: typeof sub.status === 'string' ? sub.status : 'unknown',
        billingPeriod: state.billingPeriod,
        endsAt: fields.entitlementEndAt,
        cancelAtPeriodEnd: state.cancelAtPeriodEnd
      });
    }
  }

  const verification = readFailed ? 'unavailable' : subscriptions.length > 0 ? 'verified' : 'absent';
  return { verification, subscriptions, blocking };
}

/**
 * Verified production RevenueCat state. A 404 from RevenueCat means the customer
 * does not exist yet, which is a confirmed absence, not a failure.
 */
async function checkRevenueCat({ user, nowIso }) {
  const key = Deno.env.get('REVENUECAT_SECRET_API_KEY');
  if (!key) return noResult();

  const result = await verifyUserSubscriptions({
    apiKey: key,
    userId: user.id,
    environment: 'production',
    fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) })
  });

  if (!result.ok) return noResult();

  // An item the helper cannot attribute is not evidence of absence: a Play Store
  // subscription is unattributable while Google products are unconfigured, so
  // refusing to verify is safer than reporting the account as clean.
  if (result.rejected > 0) return noResult();

  const subscriptions = result.subscriptions.map((s) => ({
    id: `rc:${s.provider}:${s.providerSubscriptionId}`,
    userId: user.id,
    ...s,
    lastVerifiedAt: nowIso
  }));

  const blocking = result.subscriptions
    .filter((s) => isBlockingLocalStatus(s.status) || RC_BLOCKING_PROVIDER_STATUSES.has(s.providerStatus))
    .map((s) => ({
      provider: s.provider,
      providerStatus: s.providerStatus,
      billingPeriod: s.billingPeriod,
      endsAt: s.entitlementEndAt,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd
    }));

  return {
    verification: subscriptions.length > 0 ? 'verified' : 'absent',
    subscriptions,
    blocking
  };
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Instructors are the only accounts that can hold Instructor Pro.
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can check purchase eligibility.' }, { status: 403 });
    }

    // Identity is the authenticated session. Any user id in the body is ignored.
    const userId = user.id;
    const now = new Date();
    const nowIso = now.toISOString();

    const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId });

    const [stripe, revenuecat] = await Promise.all([
      checkStripe({ user, records, nowIso }),
      checkRevenueCat({ user, nowIso })
    ]);

    const verified = [...stripe.subscriptions, ...revenuecat.subscriptions];
    const entitlement = resolveEntitlement({
      userId,
      records: verified,
      now,
      environment: 'production'
    });

    const base = {
      verification: { stripe: stripe.verification, revenuecat: revenuecat.verification },
      environment: 'production',
      checkedAt: nowIso
    };

    // 1. An existing subscription already grants access.
    if (entitlement.grantsAccess) {
      const granting = entitlement.subscriptions.filter((s) => s.grantsAccess);
      const chosen = granting.find((s) => s.endsAt === entitlement.endsAt) || granting[0];
      return Response.json({
        eligible: false,
        reason: 'existing_subscription',
        action: 'manage_subscription',
        message: MESSAGES.existing_subscription,
        existingSubscription: {
          provider: entitlement.provider,
          status: chosen?.status ?? null,
          billingPeriod: entitlement.billingPeriod,
          endsAt: entitlement.endsAt,
          cancelAtPeriodEnd: entitlement.cancellationScheduled
        },
        ...base
      });
    }

    // 2. No access, but a live or unresolved state that could bill twice.
    if (stripe.blocking.length > 0 || revenuecat.blocking.length > 0) {
      const concern = [...stripe.blocking, ...revenuecat.blocking][0];
      const pending = concern.providerStatus === 'pending' || concern.providerStatus === 'incomplete';
      return Response.json({
        eligible: false,
        reason: pending ? 'pending_purchase' : 'billing_issue',
        action: 'manage_subscription',
        message: pending ? MESSAGES.pending_purchase : MESSAGES.billing_issue,
        existingSubscription: {
          provider: concern.provider,
          status: concern.providerStatus,
          billingPeriod: concern.billingPeriod ?? null,
          endsAt: concern.endsAt ?? null,
          cancelAtPeriodEnd: concern.cancelAtPeriodEnd === true
        },
        ...base
      });
    }

    // 3. Nothing found, but a provider could not be read: fail closed.
    if (base.verification.stripe === 'unavailable' || base.verification.revenuecat === 'unavailable') {
      return Response.json({
        eligible: false,
        reason: 'verification_unavailable',
        action: 'retry_verification',
        message: MESSAGES.verification_unavailable,
        existingSubscription: null,
        ...base
      });
    }

    // 4. Every provider was read and reported nothing blocking.
    return Response.json({
      eligible: true,
      reason: null,
      action: 'purchase',
      message: MESSAGES.eligible,
      existingSubscription: null,
      ...base
    });
  } catch (error) {
    console.error('getInstructorPurchaseEligibility error:', error?.message);
    return Response.json({ error: 'Could not check purchase eligibility.' }, { status: 500 });
  }
}