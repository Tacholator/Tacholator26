/**
 * Stripe Instructor Pro subscription helpers.
 *
 * Pure functions only: no network calls, no entity access, no Deno globals,
 * so they can be unit tested against synthetic fixtures.
 */

/** Recognised Instructor Pro prices (monthly, yearly). */
export const PRO_PRICE_IDS = [
  'price_1TJfuF2aulA4vtEcDoXVjjjN',
  'price_1TJfuF2aulA4vtEcBLRSlsWC'
];

/**
 * Optional product ids. Price ids are the primary identifier; add product ids
 * here if a Pro price is ever replaced without a code change.
 */
export const PRO_PRODUCT_IDS: string[] = [];

const MIN_UNIX_SECONDS = 946684800; // 2000-01-01
const MAX_UNIX_SECONDS = 4102444800; // 2100-01-01

export type LocalSubscriptionStatus =
  | 'none'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'grace'
  | 'expired'
  | 'cancelled';

/**
 * Explicit Stripe status mapping. Unmapped statuses return null and must never
 * be treated as active. 'past_due' covers the dunning states, 'expired' the
 * terminal or non-collecting states.
 */
const STATUS_MAP: Record<string, LocalSubscriptionStatus> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  incomplete: 'past_due',
  incomplete_expired: 'expired',
  paused: 'expired',
  canceled: 'cancelled'
};

export function mapSubscriptionStatus(status: unknown): LocalSubscriptionStatus | null {
  if (typeof status !== 'string') return null;
  return STATUS_MAP[status] ?? null;
}

/** Validates a Unix seconds timestamp before converting it to ISO. */
export function toIsoFromUnix(value: unknown): string | null {
  let seconds: number;
  if (typeof value === 'number') {
    seconds = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    seconds = Number(value);
  } else {
    return null;
  }
  if (!Number.isFinite(seconds)) return null;
  if (seconds < MIN_UNIX_SECONDS || seconds > MAX_UNIX_SECONDS) return null;
  return new Date(seconds * 1000).toISOString();
}

function idOf(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
}

/**
 * Finds the Instructor Pro subscription item, by price id or product id.
 * Returns null when no recognised Pro item is present.
 */
export function resolveProItem(
  subscription: any,
  priceIds: string[] = PRO_PRICE_IDS,
  productIds: string[] = PRO_PRODUCT_IDS
): any | null {
  const items = subscription?.items?.data;
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    const priceId = idOf(item?.price);
    const productId = idOf(item?.price?.product);
    if (priceId && priceIds.includes(priceId)) return item;
    if (productId && productIds.includes(productId)) return item;
  }
  return null;
}

/**
 * Period boundaries for the Pro item (2025-11-17.clover and later), falling
 * back to legacy top-level fields when the item does not carry them.
 * Never derived from trial dates or by adding a month or year.
 */
export function resolveSubscriptionPeriod(
  subscription: any,
  priceIds: string[] = PRO_PRICE_IDS,
  productIds: string[] = PRO_PRODUCT_IDS
): { start: string | null; end: string | null } {
  const item = resolveProItem(subscription, priceIds, productIds);
  const start = item?.current_period_start ?? subscription?.current_period_start;
  const end = item?.current_period_end ?? subscription?.current_period_end;
  return { start: toIsoFromUnix(start), end: toIsoFromUnix(end) };
}

export interface SubscriptionState {
  status: LocalSubscriptionStatus | null;
  rawStatus: string | null;
  billingPeriod: 'monthly' | 'yearly' | null;
  periodStart: string | null;
  periodEnd: string | null;
  trialStart: string | null;
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  endedAt: string | null;
  customerId: string | null;
}

export function buildSubscriptionState(subscription: any): SubscriptionState {
  const period = resolveSubscriptionPeriod(subscription);
  const metadataPeriod = subscription?.metadata?.billingPeriod;
  return {
    status: mapSubscriptionStatus(subscription?.status),
    rawStatus: typeof subscription?.status === 'string' ? subscription.status : null,
    billingPeriod: metadataPeriod === 'yearly' || metadataPeriod === 'monthly' ? metadataPeriod : null,
    periodStart: period.start,
    periodEnd: period.end,
    trialStart: toIsoFromUnix(subscription?.trial_start),
    trialEnd: toIsoFromUnix(subscription?.trial_end),
    cancelAtPeriodEnd: subscription?.cancel_at_period_end === true,
    cancelledAt: toIsoFromUnix(subscription?.canceled_at),
    endedAt: toIsoFromUnix(subscription?.ended_at),
    customerId: idOf(subscription?.customer)
  };
}

/**
 * True when an incoming state is older than the stored one, judged on the
 * provider's own period end rather than on event timestamps. Terminal states
 * always apply, so a cancellation is never ignored as stale.
 */
export function isOlderSubscriptionState(
  incoming: { status: LocalSubscriptionStatus | null; periodEnd: string | null },
  existing: { currentPeriodEndAt?: string | null } | null
): boolean {
  if (!existing?.currentPeriodEndAt || !incoming.periodEnd) return false;
  const incomingMs = Date.parse(incoming.periodEnd);
  const existingMs = Date.parse(existing.currentPeriodEndAt);
  if (!Number.isFinite(incomingMs) || !Number.isFinite(existingMs)) return false;
  if (incomingMs >= existingMs) return false;
  if (incoming.status === 'cancelled' || incoming.status === 'expired') return false;
  return true;
}

/**
 * A newly created subscription must not replace one the user already holds in
 * a valid state. A different subscription may only be adopted once the stored
 * one is no longer granting access.
 */
export function isProtectedByExisting(
  existing: { stripeSubscriptionId?: string | null; status?: string | null } | null,
  incomingSubscriptionId: string
): boolean {
  if (!existing?.stripeSubscriptionId) return false;
  if (existing.stripeSubscriptionId === incomingSubscriptionId) return false;
  return existing.status === 'active' || existing.status === 'trialing' || existing.status === 'past_due';
}

/** Subscription reference, supporting 2025-11-17.clover and legacy invoices. */
export function resolveInvoiceSubscriptionId(invoice: any): string | null {
  const candidates = [
    invoice?.subscription,
    invoice?.parent?.subscription_details?.subscription,
    invoice?.lines?.data?.[0]?.parent?.subscription_item_details?.subscription,
    invoice?.lines?.data?.[0]?.subscription
  ];
  for (const candidate of candidates) {
    const id = idOf(candidate);
    if (id) return id;
  }
  return null;
}

/** Verified paid time for an invoice, falling back to its creation time. */
export function resolveInvoicePaidAt(invoice: any): string | null {
  return toIsoFromUnix(invoice?.status_transitions?.paid_at) ?? toIsoFromUnix(invoice?.created);
}

/** A zero-value invoice (trial or fully discounted) collects no revenue. */
export function isZeroValueInvoice(invoice: any): boolean {
  const total = Number(invoice?.total);
  const paid = Number(invoice?.amount_paid ?? 0);
  if (!Number.isFinite(total)) return false;
  return total === 0 && paid === 0;
}

/** True when the invoice predates the last payment already recorded. */
export function isInvoiceOlderThan(invoice: any, lastPaymentAt?: string | null): boolean {
  const created = toIsoFromUnix(invoice?.created);
  if (!created || !lastPaymentAt) return false;
  const createdMs = Date.parse(created);
  const lastMs = Date.parse(lastPaymentAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(lastMs)) return false;
  return createdMs < lastMs;
}