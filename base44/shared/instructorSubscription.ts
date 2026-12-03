/**
 * Instructor Pro checkout and subscription management helpers.
 *
 * Pure functions only: no network calls, no entity access, no runtime globals,
 * so every decision can be tested against synthetic fixtures.
 */

import { PRO_CURRENT_PRICES, proBillingPeriodForPriceId, resolveProItem } from './subscriptionSync.ts';

export const TRIAL_DAYS = 3;

/**
 * Selects an unused Stripe customer record without modifying
 * native subscriptions or historical subscription records.
 */
export function selectStripeCustomerRecord(
  records: any[],
  userId: string,
  customerId: string
): any | null {
  if (!Array.isArray(records) || !userId || !customerId) {
    return null;
  }

  const candidates = records.filter((r) =>
    r &&
    r.userId === userId &&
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
    ) &&
    !r.stripeSubscriptionId &&
    !r.providerSubscriptionId &&
    r.status === 'none' &&
    !r.trialConsumedAt &&
    !r.trialStartAt &&
    !r.trialEndAt
  );

  return candidates.find(
    (r) => r.stripeCustomerId === customerId
  ) || candidates.find(
    (r) => !r.stripeCustomerId
  ) || null;
}

/**
 * The prices a new purchase may use. Legacy prices stay recognised elsewhere
 * (entitlement, reconciliation, webhooks) but are never selected here, so no new
 * checkout or upgrade can land on one.
 */
export const BILLING_PERIODS: Record<'monthly' | 'yearly', string> = {
  monthly: PRO_CURRENT_PRICES.monthly,
  yearly: PRO_CURRENT_PRICES.yearly
};

export function isSupportedBillingPeriod(value: unknown): value is 'monthly' | 'yearly' {
  return value === 'monthly' || value === 'yearly';
}

/** Local statuses that mean an entitlement is, or may still become, billable. */
const BLOCKING_LOCAL_STATUSES = ['active', 'trialing', 'past_due', 'grace'];

/** Provider statuses that mean the subscription is, or may still become, billable. */
const BLOCKING_STRIPE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused'];

/** Provider statuses that prove the account has already been a subscriber. */
const CONSUMED_STRIPE_STATUSES = ['trialing', 'active', 'past_due', 'unpaid', 'canceled', 'paused'];

export function isBlockingLocalStatus(status: unknown): boolean {
  return typeof status === 'string' && BLOCKING_LOCAL_STATUSES.includes(status);
}

export function isBlockingStripeStatus(status: unknown): boolean {
  return typeof status === 'string' && BLOCKING_STRIPE_STATUSES.includes(status);
}

function blockingMessage(status: string): string {
  switch (status) {
    case 'trialing':
      return 'You already have a free trial in progress. Manage it from your billing settings.';
    case 'active':
      return 'You already have an active subscription.';
    case 'past_due':
    case 'unpaid':
    case 'incomplete':
    case 'grace':
      return 'Your existing subscription needs attention before a new one can be started. Please update your payment method.';
    case 'paused':
      return 'Your subscription is paused. Please resume or cancel it before starting a new one.';
    default:
      return 'You already have a subscription.';
  }
}

export function classifyStripeProSubscription(
  subscription: any
): 'pro' | 'unrelated' | 'unverified' {
  const items = subscription?.items;

  if (
    !items ||
    !Array.isArray(items.data) ||
    items.data.length === 0 ||
    items.has_more !== false
  ) {
    return 'unverified';
  }

  for (const item of items.data) {
    const priceId =
      typeof item?.price === 'string'
        ? item.price
        : item?.price?.id;

    if (
      typeof priceId !== 'string' ||
      !priceId.trim()
    ) {
      return 'unverified';
    }
  }

  return resolveProItem(subscription)
    ? 'pro'
    : 'unrelated';
}

export function isKnownStripeSubscriptionStatus(
  status: unknown
): boolean {
  return typeof status === 'string' && [
    'active',
    'trialing',
    'past_due',
    'unpaid',
    'incomplete',
    'incomplete_expired',
    'paused',
    'canceled'
  ].includes(status);
}

/**
 * Decides whether a new checkout may be started.
 * Provider state always wins. Local status is only used when no provider
 * history could be read for the account.
 */
export function resolveCheckoutEligibility({ records = [], stripeSubscriptions = [], authoritative = false }: {
  records?: any[];
  stripeSubscriptions?: any[];
  authoritative?: boolean;
}): { blocked: boolean; code: string | null; stripeStatus: string | null; message: string | null } {
  const blockingSub = stripeSubscriptions.find((s) => isBlockingStripeStatus(s?.status));
  if (blockingSub) {
    return {
      blocked: true,
      code: 'subscription_exists',
      stripeStatus: blockingSub.status,
      message: blockingMessage(blockingSub.status)
    };
  }

  if (!authoritative) {
    const blockingRecord = records.find((r) => isBlockingLocalStatus(r?.status));
    if (blockingRecord) {
      return {
        blocked: true,
        code: 'subscription_exists',
        stripeStatus: blockingRecord.status,
        message: blockingMessage(blockingRecord.status)
      };
    }
  }

  return { blocked: false, code: null, stripeStatus: null, message: null };
}

/**
 * Trial eligibility from history only. An abandoned checkout leaves a record
 * with status 'none' and no subscription, so it never consumes the trial.
 */
export function resolveTrialEligibility({ records = [], stripeSubscriptions = [] }: {
  records?: any[];
  stripeSubscriptions?: any[];
}): { eligible: boolean; reason: 'local_history' | 'stripe_history' | null } {
  const localConsumed = records.some((r) => {
    if (!r || typeof r !== 'object') return true;

    // Test purchases must not consume a production trial.
    if (
      r.environment === 'sandbox' ||
      r.environment === 'test'
    ) {
      return false;
    }

    if (
      r.trialConsumedAt ||
      r.trialStartAt ||
      r.trialEndAt
    ) {
      return true;
    }

    if (r.status === 'trialing') return true;

    const hasSubscriptionIdentity = !!(
      r.stripeSubscriptionId ||
      r.providerSubscriptionId
    );

    const historicalStatuses = [
      'active',
      'past_due',
      'grace',
      'expired',
      'cancelled'
    ];

    if (historicalStatuses.includes(r.status)) {
      return true;
    }

    // An unused customer record does not consume a trial.
    if (
      r.status === 'none' &&
      !hasSubscriptionIdentity
    ) {
      return false;
    }

    // Uncertain historical records must not grant another trial.
    return true;
  });

  if (localConsumed) return { eligible: false, reason: 'local_history' };

  const stripeConsumed = stripeSubscriptions.some((s) => {
    if (!s) return false;
    if (typeof s.trial_start === 'number' && s.trial_start > 0) return true;
    return CONSUMED_STRIPE_STATUSES.includes(s.status);
  });
  if (stripeConsumed) return { eligible: false, reason: 'stripe_history' };

  return { eligible: true, reason: null };
}

/** An open session for this user and price can be handed back instead of a new one. */
export function isUsableCheckoutSession(session: any, { userId, priceId, nowMs }: {
  userId: string;
  priceId: string;
  nowMs: number;
}): boolean {
  if (!session) return false;
  if (session.mode !== 'subscription') return false;
  if (session.status !== 'open') return false;
  if (!session.url) return false;
  if (session.metadata?.userId !== userId) return false;
  if (session.metadata?.priceId !== priceId) return false;
  if (typeof session.expires_at === 'number' && session.expires_at * 1000 <= nowMs) return false;
  return true;
}

/** Checkout parameters. Price, customer and trial are all server-decided. */
export function buildCheckoutSessionParams({ customerId, priceId, userId, billingPeriod, trialDays, baseUrl }: {
  customerId: string;
  priceId: string;
  userId: string;
  billingPeriod: 'monthly' | 'yearly';
  trialDays: number;
  baseUrl: string;
}): Record<string, any> {
  const subscriptionData: Record<string, any> = {
    metadata: { userId, billingPeriod }
  };
  if (trialDays > 0) subscriptionData.trial_period_days = trialDays;

  return {
    allow_promotion_codes: true,
    customer: customerId,
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: subscriptionData,
    payment_method_collection: 'always',
    metadata: { userId, billingPeriod, priceId },
    success_url: `${baseUrl}/InstructorSubscription?subscribed=true`,
    cancel_url: `${baseUrl}/InstructorSubscription`
  };
}

/** Deterministic per user and price within a window, so simultaneous requests collapse. */
export function buildCheckoutIdempotencyKey(userId: string, priceId: string, nowMs: number, windowMs = 30 * 60 * 1000): string {
  return `checkout_${userId}_${priceId}_${Math.floor(nowMs / windowMs)}`;
}

export function buildCustomerIdempotencyKey(userId: string): string {
  return `customer_${userId}`;
}

export function buildCancellationIdempotencyKey(subscriptionId: string, immediate: boolean): string {
  return immediate ? `sub_cancel_${subscriptionId}` : `sub_cancel_eop_${subscriptionId}`;
}

export function buildUpgradeIdempotencyKey(subscriptionId: string, targetPriceId: string, periodStartUnix?: number | null): string {
  return `sub_upgrade_${subscriptionId}_${targetPriceId}_${periodStartUnix ?? 'na'}`;
}

export type CancellationAction =
  | 'already_cancelled'
  | 'already_scheduled'
  | 'cancel_now'
  | 'schedule_end_of_period';

/** Preserves the existing policy: trials cancel immediately, paid plans at period end. */
export function resolveCancellationAction(subscription: any): { action: CancellationAction; reason: string | null } {
  if (subscription?.status === 'canceled') {
    return { action: 'already_cancelled', reason: null };
  }
  if (subscription?.cancel_at_period_end === true) {
    return { action: 'already_scheduled', reason: null };
  }
  if (subscription?.status === 'trialing') {
    return { action: 'cancel_now', reason: 'trial' };
  }
  if (subscription?.status === 'active' || subscription?.status === 'past_due') {
    return { action: 'schedule_end_of_period', reason: null };
  }
  return { action: 'cancel_now', reason: 'non_billable_state' };
}

const UPGRADE_MESSAGES: Record<string, string> = {
  status: 'Your subscription is not in a state that can be upgraded.',
  not_instructor_pro: 'This subscription is not an Instructor Pro subscription.',
  no_item: 'Could not find the subscription item to upgrade.',
  already_yearly: 'Already on the annual plan.',
  unsupported_price: 'This subscription cannot be upgraded automatically.',
  scheduled_to_cancel: 'This subscription is scheduled to cancel and cannot be upgraded.'
};

/** Upgrade eligibility from provider state only. */
export function isUpgradeEligible(subscription: any): {
  ok: boolean;
  reason: string | null;
  message: string | null;
  itemId?: string;
  targetPriceId?: string;
} {
  const status = subscription?.status;
  if (status !== 'active' && status !== 'trialing') {
    return { ok: false, reason: 'status', message: UPGRADE_MESSAGES.status };
  }

  const item = resolveProItem(subscription);
  if (!item) return { ok: false, reason: 'not_instructor_pro', message: UPGRADE_MESSAGES.not_instructor_pro };

  const itemId = typeof item.id === 'string' ? item.id : null;
  const priceId = typeof item.price === 'string' ? item.price : item.price?.id;
  if (!itemId || !priceId) return { ok: false, reason: 'no_item', message: UPGRADE_MESSAGES.no_item };

  // Any recognised annual price is already annual, legacy included.
  const currentPeriod = proBillingPeriodForPriceId(priceId);
  if (currentPeriod === 'yearly') {
    return { ok: false, reason: 'already_yearly', message: UPGRADE_MESSAGES.already_yearly };
  }
  // A monthly subscriber on either price upgrades onto the current annual price.
  if (currentPeriod !== 'monthly') {
    return { ok: false, reason: 'unsupported_price', message: UPGRADE_MESSAGES.unsupported_price };
  }
  if (subscription.cancel_at_period_end === true) {
    return { ok: false, reason: 'scheduled_to_cancel', message: UPGRADE_MESSAGES.scheduled_to_cancel };
  }

  return {
    ok: true,
    reason: null,
    message: null,
    itemId,
    targetPriceId: BILLING_PERIODS.yearly
  };
}

export function billingPeriodForPriceId(priceId: unknown): 'monthly' | 'yearly' | null {
  return proBillingPeriodForPriceId(priceId);
}

/** Billing period read from the verified provider subscription, never from the request. */
export function billingPeriodForSubscription(subscription: any): 'monthly' | 'yearly' | null {
  const item = resolveProItem(subscription);
  const priceId = typeof item?.price === 'string' ? item.price : item?.price?.id;
  return billingPeriodForPriceId(priceId);
}

/** The configured price must be active, recurring and match the requested period. */
export function validateProPrice(price: any, billingPeriod: 'monthly' | 'yearly'): {
  ok: boolean;
  reason: string | null;
  amount?: number;
  currency?: string;
  interval?: string;
} {
  if (!price || price.deleted) return { ok: false, reason: 'unavailable' };
  if (price.active !== true) return { ok: false, reason: 'inactive' };

  const recurring = price.recurring;
  if (!recurring) return { ok: false, reason: 'not_recurring' };

  const expectedInterval = billingPeriod === 'yearly' ? 'year' : 'month';
  if (recurring.interval !== expectedInterval) return { ok: false, reason: 'interval_mismatch' };
  if ((recurring.interval_count ?? 1) !== 1) return { ok: false, reason: 'interval_mismatch' };

  if (!Number.isFinite(price.unit_amount) || price.unit_amount <= 0) {
    return { ok: false, reason: 'invalid_amount' };
  }

  return { ok: true, reason: null, amount: price.unit_amount, currency: price.currency, interval: recurring.interval };
}

/** Currency label for the offer shown before payment. */
export function formatPriceLabel(amount: unknown, currency: unknown): string | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const code = typeof currency === 'string' && currency ? currency.toUpperCase() : 'GBP';
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(amount / 100);
  } catch {
    return null;
  }
}

function customerIdOf(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
}

/** The subscription must be the user's own, by metadata or by their stored customer. */
export function subscriptionBelongsToUser({ subscription, userId, customerId }: {
  subscription: any;
  userId: string;
  customerId?: string | null;
}): boolean {
  if (!subscription || !userId) return false;
  if (subscription.metadata?.userId === userId) return true;
  const subCustomer = customerIdOf(subscription.customer);
  return !!customerId && !!subCustomer && subCustomer === customerId;
}

/**
 * Strict ownership verification using a customer retrieved
 * directly from Stripe, not an unverified local customer ID.
 */
export function verifyStripeSubscriptionOwnership({
  subscription,
  customer,
  userId
}: {
  subscription: any;
  customer: any;
  userId: string;
}): { ok: boolean; reason: string | null } {
  const deny = (reason: string) => ({ ok: false, reason });

  if (typeof userId !== 'string' || !userId.trim()) {
    return deny('invalid_user');
  }

  if (!customer || customer.deleted) {
    return deny('customer_unavailable');
  }

  if (
    typeof customer.id !== 'string' ||
    !customer.id.trim()
  ) {
    return deny('invalid_customer_id');
  }

  if (!customerBelongsToUser(customer, userId)) {
    return deny('customer_ownership_unverified');
  }

  if (customer.livemode !== true) {
    return deny('customer_environment_unverified');
  }

  if (
    !subscription ||
    typeof subscription.id !== 'string' ||
    !subscription.id.trim()
  ) {
    return deny('invalid_subscription');
  }

  if (subscription.livemode !== true) {
    return deny('subscription_environment_unverified');
  }

  if (customerIdOf(subscription.customer) !== customer.id) {
    return deny('subscription_customer_mismatch');
  }

  const owner = subscription.metadata?.userId;

  if (
    owner !== undefined &&
    owner !== null &&
    owner !== '' &&
    owner !== userId
  ) {
    return deny('subscription_owner_mismatch');
  }

  return { ok: true, reason: null };
}

/** The Stripe customer must carry this user's id in metadata. */
export function customerBelongsToUser(customer: any, userId: string): boolean {
  if (!customer || customer.deleted) return false;
  return !!userId && customer.metadata?.userId === userId;
}

/** Maps provider failures to a safe HTTP response. */
/**
 * An upgrade is only a paid upgrade when the provider confirms a settled
 * subscription. Incomplete and past-due results mean the money was not taken.
 */
export function isPaidUpgradeStatus(status: unknown): boolean {
  return status === 'active' || status === 'trialing';
}

export function classifyStripeError(error: any): { status: number; message: string } {
  const type = error?.type;
  const statusCode = error?.statusCode;

  if (type === 'StripeCardError' || statusCode === 402) {
    return { status: 402, message: 'Your card was declined. Please try a different payment method.' };
  }
  if (error?.code === 'resource_missing' || statusCode === 404) {
    return { status: 404, message: 'This subscription could not be found with the payment provider.' };
  }
  if (type === 'StripeRateLimitError' || statusCode === 429) {
    return { status: 429, message: 'Too many attempts. Please try again in a moment.' };
  }
  if (type === 'StripeAuthenticationError' || type === 'StripePermissionError') {
    return { status: 502, message: 'The payment provider rejected the request.' };
  }
  if (type === 'StripeConnectionError' || type === 'StripeAPIError' || type === 'StripeIdempotencyError') {
    return { status: 503, message: 'The payment provider is temporarily unavailable. Please try again shortly.' };
  }
  if (type === 'StripeInvalidRequestError' || statusCode === 400) {
    return { status: 400, message: 'The request could not be completed with the payment provider.' };
  }
  return { status: 500, message: error?.message || 'Something went wrong. Please try again.' };
}

function invoiceIdOf(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
}

/** Latest invoice reference, whether Stripe expanded it or sent just an id. */
export function latestInvoiceIdOf(subscription: any): string | null {
  return invoiceIdOf(subscription?.latest_invoice);
}

/**
 * An upgrade is settled only when the provider confirms the money was taken.
 * Subscription status alone is not payment evidence: Stripe keeps a subscription
 * active while a proration invoice is still open or unpaid.
 */
export function resolveUpgradeSettlement(
  subscription: any,
  invoice: any
): { settled: boolean; reason: string | null } {
  const billable = isPaidUpgradeStatus(subscription?.status);

  if (!invoice) {
    return billable ? { settled: true, reason: null } : { settled: false, reason: 'subscription_status' };
  }

  const invoiceStatus = typeof invoice.status === 'string' ? invoice.status : null;
  const amountDue = Number(invoice.amount_due ?? invoice.total ?? 0);
  const amountPaid = Number(invoice.amount_paid ?? 0);

  if (invoiceStatus === 'paid') return { settled: true, reason: null };

  if (invoiceStatus === 'open') {
    // A zero-value invoice (trial or fully discounted) collects nothing and is
    // settled the moment it is issued.
    if (Number.isFinite(amountDue) && Number.isFinite(amountPaid) && amountDue <= amountPaid) {
      return { settled: true, reason: null };
    }
    return { settled: false, reason: 'payment_pending' };
  }

  if (invoiceStatus === 'void' || invoiceStatus === 'uncollectible' || invoiceStatus === 'draft') {
    return { settled: false, reason: 'payment_not_collected' };
  }

  return billable ? { settled: true, reason: null } : { settled: false, reason: 'subscription_status' };
}