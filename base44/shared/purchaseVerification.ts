import { collectStripePages } from './stripePagination.ts';
import {
  BILLING_PERIODS,
  classifyStripeProSubscription,
  isKnownStripeSubscriptionStatus,
  resolveCheckoutEligibility,
  customerBelongsToUser,
  verifyStripeSubscriptionOwnership,
  isUsableCheckoutSession
} from './instructorSubscription.ts';
import {
  RC_API_BASE,
  RC_PROJECT_ID,
  resolveRevenueCatPurchaseEligibility,
  verifyUserSubscriptions
} from './revenueCat.ts';
import { buildSubscriptionState } from './subscriptionSync.ts';

/**
 * One purchase verification process for Instructor Pro.
 *
 * Both the Stripe web checkout and the native RevenueCat preflight read their
 * provider evidence here and take their verdict from the same function, so the
 * two paths cannot disagree. This module owns provider I/O and orchestration
 * only: every decision is delegated to the existing helpers in
 * instructorSubscription.ts, revenueCat.ts and subscriptionSync.ts.
 *
 * Nothing here writes. No record, subscription, customer, price or promotion is
 * modified, and no checkout session is created.
 */

export type PurchaseTarget = 'stripe' | 'native';
export type EvidenceStatus = 'verified' | 'absent' | 'unavailable';

export type PurchaseReason =
  | 'existing_subscription'
  | 'billing_issue'
  | 'pending_purchase'
  | 'checkout_outstanding'
  | 'verification_unavailable'
  | null;

export interface OpenCheckout {
  session: any;
  customerId: string;
  priceId: string;
}

export interface StripeEvidence {
  ok: boolean;
  reason: string | null;
  customers: Map<string, any>;
  subscriptions: any[];
  openSessions: OpenCheckout[];
  authoritative: boolean;
}

export interface RevenueCatEvidence {
  status: EvidenceStatus;
  reason: string | null;
  blocking: PurchaseReason;
  subscriptions: any[];
  /** The subscription that is actually stopping a purchase, when one is. */
  blockingSubscription?: any | null;
}

export interface ExistingSubscription {
  provider: string | null;
  status: string | null;
  billingPeriod: string | null;
  endsAt: string | null;
  cancelAtPeriodEnd: boolean;
}

export interface PurchaseVerdict {
  eligible: boolean;
  reason: PurchaseReason;
  action: 'purchase' | 'resume_checkout' | 'manage_subscription' | 'retry_verification';
  message: string;
  verification: { stripe: EvidenceStatus; revenuecat: EvidenceStatus };
  existingSubscription: ExistingSubscription | null;
  resumeCheckout: { url: string } | null;
  stripeCustomerId: string | null;
  openCheckouts: number;
}

export const PURCHASE_MESSAGES = {
  existing_subscription: 'You already have an Instructor Pro subscription. Manage it instead of starting another.',
  billing_issue: 'Your existing subscription has an unresolved billing issue. Please update your payment method before starting a new one.',
  pending_purchase: 'A purchase is already in progress. Please finish or cancel it before starting another.',
  checkout_outstanding: 'You already have an outstanding checkout for another Instructor Pro plan. Please complete it or wait for it to expire.',
  multiple_checkouts: 'Multiple outstanding Instructor Pro checkout sessions were found. Please contact support before starting another purchase.',
  checkout_plan_unconfirmed: 'You already have an outstanding Instructor Pro checkout. Please complete it before starting another.',
  native_blocked_by_checkout: 'You already have an outstanding web checkout for Instructor Pro. Please complete it before purchasing in the app.',
  verification_unavailable: 'We could not verify your subscription history. Please try again later or contact support.',
  resume: 'An existing checkout is ready to continue.',
  eligible: 'No existing subscription was found. You can start a new purchase.'
};

function emptyStripe(reason: string): StripeEvidence {
  return {
    ok: false,
    reason,
    customers: new Map(),
    subscriptions: [],
    openSessions: [],
    authoritative: false
  };
}

/**
 * Verified production Stripe state for one instructor: every stored customer,
 * every discovered customer, every tracked subscription, the complete
 * subscription history of each verified customer, and any outstanding
 * Instructor Pro checkout.
 *
 * Any ambiguity fails closed. The caller never sees a partially verified view.
 */
export async function collectStripeEvidence({ stripe, user, records }: {
  stripe: any;
  user: any;
  records: any[];
}): Promise<StripeEvidence> {
  if (!stripe) return emptyStripe('stripe_unconfigured');

  if (!Array.isArray(records)) return emptyStripe('invalid_local_records');

  if (records.some((r) => !r || r.userId !== user.id)) {
    return emptyStripe('invalid_local_ownership');
  }

  const stripeRecords = records.filter((r) =>
    (
      r.provider === 'stripe' ||
      r.provider === undefined ||
      r.provider === null
    ) &&
    (
      r.environment === 'production' ||
      r.environment === 'live' ||
      r.environment === undefined ||
      r.environment === null
    )
  );

  const verifiedCustomers = new Map<string, any>();

  const validCustomer = (customer: any) =>
    customerBelongsToUser(customer, user.id) &&
    customer.livemode === true &&
    typeof customer.id === 'string' &&
    customer.id.length > 0;

  const storedCustomerIds = [...new Set(
    stripeRecords
      .map((r) => r.stripeCustomerId)
      .filter(Boolean)
  )];

  for (const id of storedCustomerIds) {
    let customer;

    try {
      customer = await stripe.customers.retrieve(id);
    } catch {
      return emptyStripe('stored_customer_unavailable');
    }

    if (!validCustomer(customer) || customer.id !== id) {
      return emptyStripe('stored_customer_unverified');
    }

    verifiedCustomers.set(customer.id, customer);
  }

  // Email is used for discovery, never as ownership evidence.
  if (user.email) {
    const discovered = await collectStripePages(
      (cursor) => stripe.customers.list({
        email: user.email,
        limit: 100,
        ...(cursor ? { starting_after: cursor } : {})
      })
    );

    if (!discovered.ok) {
      return emptyStripe('customer_history_incomplete');
    }

    for (const customer of discovered.items) {
      if (customer.metadata?.userId !== user.id) continue;

      if (!validCustomer(customer)) {
        return emptyStripe('discovered_customer_unverified');
      }

      verifiedCustomers.set(customer.id, customer);
    }
  }

  // Tracked subscriptions, verified against the customer Stripe returns.
  const trackedIds = [...new Set(
    stripeRecords
      .map((r) => r.stripeSubscriptionId)
      .filter(Boolean)
  )];

  const subscriptionsById = new Map<string, any>();

  for (const id of trackedIds) {
    let subscription;

    try {
      subscription = await stripe.subscriptions.retrieve(id);
    } catch {
      return emptyStripe('tracked_subscription_unavailable');
    }

    if (!subscription || subscription.id !== id) {
      return emptyStripe('tracked_subscription_invalid');
    }

    const ownerCustomerId =
      typeof subscription.customer === 'string'
        ? subscription.customer
        : subscription.customer?.id;

    if (!ownerCustomerId) {
      return emptyStripe('subscription_customer_missing');
    }

    let customer = verifiedCustomers.get(ownerCustomerId);

    if (!customer) {
      try {
        customer = await stripe.customers.retrieve(ownerCustomerId);
      } catch {
        return emptyStripe('subscription_customer_unavailable');
      }

      if (
        !validCustomer(customer) ||
        customer.id !== ownerCustomerId
      ) {
        return emptyStripe('subscription_customer_unverified');
      }

      verifiedCustomers.set(customer.id, customer);
    }

    const ownership = verifyStripeSubscriptionOwnership({
      subscription,
      customer,
      userId: user.id
    });

    if (!ownership.ok) {
      return emptyStripe(ownership.reason);
    }

    subscriptionsById.set(subscription.id, subscription);
  }

  // Complete subscription history for every verified customer.
  for (const customer of verifiedCustomers.values()) {
    const history = await collectStripePages(
      (cursor) => stripe.subscriptions.list({
        customer: customer.id,
        status: 'all',
        limit: 100,
        ...(cursor ? { starting_after: cursor } : {})
      })
    );

    if (!history.ok) {
      return emptyStripe('subscription_history_incomplete');
    }

    for (const subscription of history.items) {
      const ownership = verifyStripeSubscriptionOwnership({
        subscription,
        customer,
        userId: user.id
      });

      if (!ownership.ok) {
        return emptyStripe(ownership.reason);
      }

      subscriptionsById.set(subscription.id, subscription);
    }
  }

  // Only verified Instructor Pro subscriptions affect Pro eligibility.
  const subscriptions: any[] = [];

  for (const subscription of subscriptionsById.values()) {
    const classification = classifyStripeProSubscription(subscription);

    if (classification === 'unverified') {
      return emptyStripe('subscription_products_unverified');
    }

    if (classification === 'unrelated') {
      continue;
    }

    if (!isKnownStripeSubscriptionStatus(subscription.status)) {
      return emptyStripe('subscription_status_unverified');
    }

    subscriptions.push(subscription);
  }

  // Outstanding checkout sessions across verified customers.
  const openSessions: OpenCheckout[] = [];
  const proPriceIds = Object.values(BILLING_PERIODS);
  const nowMs = Date.now();

  for (const customer of verifiedCustomers.values()) {
    const sessions = await collectStripePages(
      (cursor) => stripe.checkout.sessions.list({
        customer: customer.id,
        status: 'open',
        limit: 100,
        ...(cursor ? { starting_after: cursor } : {})
      })
    );

    if (!sessions.ok) {
      return emptyStripe('checkout_history_incomplete');
    }

    for (const session of sessions.items) {
      if (session.mode === 'payment' || session.mode === 'setup') {
        continue;
      }

      if (session.mode !== 'subscription') {
        return emptyStripe('checkout_mode_unverified');
      }

      const sessionCustomerId =
        typeof session.customer === 'string'
          ? session.customer
          : session.customer?.id;

      if (
        sessionCustomerId !== customer.id ||
        session.livemode !== true ||
        session.status !== 'open'
      ) {
        return emptyStripe('checkout_identity_unverified');
      }

      if (
        !Number.isFinite(session.expires_at) ||
        session.expires_at <= 0
      ) {
        return emptyStripe('checkout_expiry_unverified');
      }

      if (session.expires_at * 1000 <= nowMs) {
        continue;
      }

      const sessionOwner = session.metadata?.userId;

      if (sessionOwner && sessionOwner !== user.id) {
        return emptyStripe('checkout_owner_mismatch');
      }

      // Verify actual checkout line items, not metadata alone.
      const lineItems = await collectStripePages(
        (cursor) => stripe.checkout.sessions.listLineItems(
          session.id,
          {
            limit: 100,
            ...(cursor ? { starting_after: cursor } : {})
          }
        )
      );

      if (!lineItems.ok || lineItems.items.length === 0) {
        return emptyStripe('checkout_products_unverified');
      }

      const itemPriceIds = lineItems.items.map((item) =>
        typeof item.price === 'string'
          ? item.price
          : item.price?.id
      );

      if (itemPriceIds.some((id) => !id)) {
        return emptyStripe('checkout_price_unverified');
      }

      const matchingPrices = itemPriceIds.filter(
        (id) => proPriceIds.includes(id)
      );

      if (matchingPrices.length === 0) {
        continue;
      }

      if (
        matchingPrices.length !== 1 ||
        lineItems.items.length !== 1 ||
        lineItems.items[0].quantity !== 1 ||
        sessionOwner !== user.id ||
        session.metadata?.priceId !== matchingPrices[0]
      ) {
        return emptyStripe('checkout_details_unverified');
      }

      openSessions.push({
        session,
        customerId: customer.id,
        priceId: matchingPrices[0]
      });
    }
  }

  return {
    ok: true,
    reason: null,
    customers: verifiedCustomers,
    subscriptions,
    openSessions,
    authoritative: verifiedCustomers.size > 0
  };
}

/**
 * A fetch that behaves the same in every runtime the functions run on.
 *
 * RevenueCat's reader asks for `redirect: 'error'` and a shared AbortSignal,
 * which is not honoured identically everywhere. The same guarantee is kept here
 * explicitly: any redirect is refused, and the request is bounded by its own
 * timeout. The underlying failure is recorded for diagnostics.
 */
function createRevenueCatFetch(timeoutMs: number, diagnostics: { error: string | null }) {
  return async (url: string, init?: any): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    // The reader owns one overall verification deadline and passes it in as the
    // request signal. Forwarding it makes that the real budget: whichever fires
    // first, the overall deadline or this request's own guard, aborts the
    // request, instead of every page getting a fresh allowance.
    const deadline: AbortSignal | undefined = init?.signal;
    const abortOnDeadline = () => controller.abort();

    if (deadline?.aborted) {
      clearTimeout(timer);
      throw new Error('verification_deadline_exceeded');
    }

    if (deadline && typeof (deadline as any).addEventListener === 'function') {
      deadline.addEventListener('abort', abortOnDeadline);
    }

    try {
      const response = await fetch(url, {
        headers: init?.headers,
        redirect: 'manual',
        signal: controller.signal
      });

      if (response.status >= 300 && response.status < 400) {
        throw new Error('redirect_blocked');
      }

      return response;
    } catch (error) {
      if (!diagnostics.error) {
        diagnostics.error = deadline?.aborted
          ? 'verification_deadline_exceeded'
          : String((error as any)?.message || error);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (deadline && typeof (deadline as any).removeEventListener === 'function') {
        deadline.removeEventListener('abort', abortOnDeadline);
      }
    }
  };
}

/**
 * A 404 only means "no such customer" once the credentials and project behind
 * the request are proven valid. Anything else is a configuration failure, an
 * authentication failure, a wrong project id or an outage, and never absence.
 */
async function probeRevenueCatConfiguration({ apiKey, fetchImpl, timeoutMs }: {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
}): Promise<{ ok: boolean; reason: string | null }> {
  const doFetch = fetchImpl ?? fetch;
  // The project metadata endpoint is not readable with every RevenueCat key, so
  // validity is proven with the customer listing of the same project: a 200
  // there means the credentials and the project id are both real.
  const url = `${RC_API_BASE}/projects/${encodeURIComponent(RC_PROJECT_ID)}/customers?limit=1`;

  try {
    const response = await doFetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json'
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (response.status === 200) return { ok: true, reason: null };
    if (response.status === 401 || response.status === 403) {
      return { ok: false, reason: 'revenuecat_auth_failed' };
    }
    if (response.status === 404) {
      return { ok: false, reason: 'revenuecat_project_mismatch' };
    }
    return { ok: false, reason: 'revenuecat_configuration_unverified' };
  } catch {
    return { ok: false, reason: 'revenuecat_unreachable' };
  }
}

function classifyRevenueCatBlock(subscriptions: any[]): PurchaseReason {
  const statuses = subscriptions.map((s) => s?.providerStatus);

  if (statuses.includes('pending')) return 'pending_purchase';

  const billing = [
    'billing_grace_period',
    'in_grace_period',
    'billing_retry',
    'on_hold',
    'paused'
  ];

  if (statuses.some((s) => billing.includes(s))) return 'billing_issue';

  return 'existing_subscription';
}

const BLOCKING_BILLING_STATUSES = [
  'billing_grace_period',
  'in_grace_period',
  'billing_retry',
  'on_hold',
  'paused'
];

/**
 * The one subscription actually stopping a purchase, matched to the reason it
 * blocks for, rather than whichever record the provider happened to return
 * first. Naming the right one is what lets the app send the instructor to the
 * provider that really holds it.
 */
function findBlockingSubscription(
  subscriptions: any[],
  blocking: PurchaseReason,
  now: Date
): any | null {
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const nowMs = now.getTime();

  const blocksNow = (sub: any) => {
    const status = typeof sub?.providerStatus === 'string' ? sub.providerStatus : '';

    if (
      status === 'active' ||
      status === 'trialing' ||
      status === 'pending' ||
      BLOCKING_BILLING_STATUSES.includes(status)
    ) {
      return true;
    }

    if (status === 'canceled') {
      const end = Date.parse(sub?.entitlementEndAt ?? sub?.currentPeriodEndAt);
      return Number.isFinite(end) && end > nowMs;
    }

    return false;
  };

  const candidates = list.filter(blocksNow);
  if (candidates.length === 0) return null;

  if (blocking === 'pending_purchase') {
    return candidates.find((sub) => sub?.providerStatus === 'pending') ?? candidates[0];
  }

  if (blocking === 'billing_issue') {
    return candidates.find((sub) => BLOCKING_BILLING_STATUSES.includes(sub?.providerStatus)) ?? candidates[0];
  }

  // An active or still-paid subscription: the one running longest is the one
  // that will keep blocking, so that is the one worth naming.
  return candidates.reduce((latest, sub) => {
    const latestEnd = Date.parse(latest?.entitlementEndAt ?? latest?.currentPeriodEndAt ?? '') || 0;
    const subEnd = Date.parse(sub?.entitlementEndAt ?? sub?.currentPeriodEndAt ?? '') || 0;
    return subEnd > latestEnd ? sub : latest;
  }, candidates[0]);
}

/** Verified production RevenueCat state, with absence proven before it counts. */
export async function collectRevenueCatEvidence({ user, fetchImpl, now = new Date(), timeoutMs = 15000 }: {
  user: any;
  fetchImpl?: typeof fetch;
  now?: Date;
  timeoutMs?: number;
}): Promise<RevenueCatEvidence> {
  const apiKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');

  if (!apiKey) {
    return { status: 'unavailable', reason: 'revenuecat_api_key_missing', blocking: null, subscriptions: [] };
  }

  const diagnostics: { error: string | null } = { error: null };
  const doFetch = fetchImpl ?? createRevenueCatFetch(timeoutMs, diagnostics);

  const describe = (reason: string) =>
    diagnostics.error ? `${reason}:${diagnostics.error}` : reason;

  const verification = await verifyUserSubscriptions({
    apiKey,
    userId: user.id,
    environment: 'production',
    fetchImpl: doFetch,
    timeoutMs
  });

  if (!verification.ok) {
    return {
      status: 'unavailable',
      reason: describe(verification.error ?? 'revenuecat_verification_failed'),
      blocking: null,
      subscriptions: []
    };
  }

  if (verification.status === 404) {
    const configuration = await probeRevenueCatConfiguration({ apiKey, fetchImpl: doFetch, timeoutMs });

    if (!configuration.ok) {
      return {
        status: 'unavailable',
        reason: describe(configuration.reason ?? 'revenuecat_configuration_unverified'),
        blocking: null,
        subscriptions: []
      };
    }

    return { status: 'absent', reason: null, blocking: null, subscriptions: [] };
  }

  const eligibility = resolveRevenueCatPurchaseEligibility(verification, now);

  if (eligibility.eligible) {
    return { status: 'verified', reason: null, blocking: null, subscriptions: verification.subscriptions };
  }

  if (eligibility.reason === 'revenuecat_existing_subscription') {
    const blocking = classifyRevenueCatBlock(verification.subscriptions);
    return {
      status: 'verified',
      reason: eligibility.reason,
      blocking,
      subscriptions: verification.subscriptions,
      blockingSubscription: findBlockingSubscription(verification.subscriptions, blocking, now)
    };
  }

  // A cancellation keeps the period already paid for, so it blocks until the
  // verified entitlement actually expires.
  if (eligibility.reason === 'revenuecat_remaining_paid_period') {
    return {
      status: 'verified',
      reason: eligibility.reason,
      blocking: 'existing_subscription',
      subscriptions: verification.subscriptions,
      blockingSubscription: findBlockingSubscription(
        verification.subscriptions,
        'existing_subscription',
        now
      )
    };
  }

  return {
    status: 'unavailable',
    reason: eligibility.reason,
    blocking: null,
    subscriptions: verification.subscriptions
  };
}

function stripeReasonFor(status: string | null): PurchaseReason {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'existing_subscription';
    case 'incomplete':
      return 'pending_purchase';
    default:
      return 'billing_issue';
  }
}

function messageFor(reason: PurchaseReason): string {
  switch (reason) {
    case 'existing_subscription':
      return PURCHASE_MESSAGES.existing_subscription;
    case 'billing_issue':
      return PURCHASE_MESSAGES.billing_issue;
    case 'pending_purchase':
      return PURCHASE_MESSAGES.pending_purchase;
    case 'checkout_outstanding':
      return PURCHASE_MESSAGES.checkout_outstanding;
    case 'verification_unavailable':
      return PURCHASE_MESSAGES.verification_unavailable;
    default:
      return PURCHASE_MESSAGES.eligible;
  }
}

/**
 * The single purchase decision.
 *
 * Order matters: a state that positively proves an existing subscription is
 * reported as such, a state that cannot be verified fails closed, and an
 * outstanding checkout is only ever resumable for the web target on the plan
 * that was actually requested.
 */
export function resolvePurchaseVerdict({
  target,
  requestedBillingPeriod,
  userId,
  stripe,
  revenuecat,
  records,
  now = new Date()
}: {
  target: PurchaseTarget;
  requestedBillingPeriod: 'monthly' | 'yearly' | null;
  userId: string;
  stripe: StripeEvidence;
  revenuecat: RevenueCatEvidence;
  records: any[];
  now?: Date;
}): PurchaseVerdict {
  const verification = {
    stripe: (stripe.ok
      ? (stripe.subscriptions.length > 0 ? 'verified' : 'absent')
      : 'unavailable') as EvidenceStatus,
    revenuecat: revenuecat.status
  };

  const customerId = stripe.customers.size > 0
    ? (stripe.customers.keys().next().value ?? null)
    : null;

  const blocked = (
    reason: PurchaseReason,
    action: PurchaseVerdict['action'],
    message: string,
    existingSubscription: ExistingSubscription | null = null
  ): PurchaseVerdict => ({
    eligible: false,
    reason,
    action,
    message,
    verification,
    existingSubscription,
    resumeCheckout: null,
    stripeCustomerId: customerId,
    openCheckouts: stripe.openSessions.length
  });

  // Stripe could not be read or could not be trusted.
  if (!stripe.ok) {
    return blocked('verification_unavailable', 'retry_verification', PURCHASE_MESSAGES.verification_unavailable);
  }

  // RevenueCat could not be read, or its state is ambiguous.
  if (revenuecat.status === 'unavailable') {
    return blocked('verification_unavailable', 'retry_verification', PURCHASE_MESSAGES.verification_unavailable);
  }

  // A live or unresolved native subscription.
  if (revenuecat.blocking) {
    const sub = revenuecat.blockingSubscription ?? revenuecat.subscriptions[0];
    return blocked(
      revenuecat.blocking,
      'manage_subscription',
      messageFor(revenuecat.blocking),
      {
        provider: sub?.provider ?? null,
        status: sub?.providerStatus ?? null,
        billingPeriod: sub?.billingPeriod ?? null,
        endsAt: sub?.entitlementEndAt ?? sub?.currentPeriodEndAt ?? null,
        cancelAtPeriodEnd: sub?.cancelAtPeriodEnd === true
      }
    );
  }

  // A live or unresolved Stripe subscription.
  const eligibility = resolveCheckoutEligibility({
    records,
    stripeSubscriptions: stripe.subscriptions,
    authoritative: stripe.authoritative
  });

  if (eligibility.blocked) {
    const reason = stripeReasonFor(eligibility.stripeStatus);
    const blockingSub = stripe.subscriptions.find(
      (s) => s?.status === eligibility.stripeStatus
    );
    const state = blockingSub ? buildSubscriptionState(blockingSub) : null;

    return blocked(reason, 'manage_subscription', messageFor(reason), {
      provider: blockingSub ? 'stripe' : null,
      status: eligibility.stripeStatus,
      billingPeriod: state?.billingPeriod ?? null,
      endsAt: state?.periodEnd ?? null,
      cancelAtPeriodEnd: state?.cancelAtPeriodEnd === true
    });
  }

  if (stripe.openSessions.length > 1) {
    return blocked('checkout_outstanding', 'manage_subscription', PURCHASE_MESSAGES.multiple_checkouts);
  }

  if (stripe.openSessions.length === 1) {
    const existing = stripe.openSessions[0];

    // A native purchase never races an outstanding web checkout.
    if (target !== 'stripe') {
      return blocked('checkout_outstanding', 'manage_subscription', PURCHASE_MESSAGES.native_blocked_by_checkout);
    }

    // Without a requested plan there is nothing to prove a match against.
    if (!requestedBillingPeriod) {
      return blocked('checkout_outstanding', 'manage_subscription', PURCHASE_MESSAGES.checkout_plan_unconfirmed);
    }

    const requestedPriceId = BILLING_PERIODS[requestedBillingPeriod];

    if (existing.priceId !== requestedPriceId) {
      return blocked('checkout_outstanding', 'manage_subscription', PURCHASE_MESSAGES.checkout_outstanding);
    }

    if (!isUsableCheckoutSession(existing.session, {
      userId,
      priceId: requestedPriceId,
      nowMs: now.getTime()
    })) {
      return blocked('verification_unavailable', 'retry_verification', PURCHASE_MESSAGES.verification_unavailable);
    }

    return {
      eligible: true,
      reason: null,
      action: 'resume_checkout',
      message: PURCHASE_MESSAGES.resume,
      verification,
      existingSubscription: null,
      resumeCheckout: { url: existing.session.url },
      stripeCustomerId: existing.customerId,
      openCheckouts: 1
    };
  }

  return {
    eligible: true,
    reason: null,
    action: 'purchase',
    message: PURCHASE_MESSAGES.eligible,
    verification,
    existingSubscription: null,
    resumeCheckout: null,
    stripeCustomerId: customerId,
    openCheckouts: 0
  };
}