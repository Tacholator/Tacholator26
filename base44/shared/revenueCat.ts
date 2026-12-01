/**
 * RevenueCat V2 integration helpers.
 *
 * Normalisation, authentication and a thin read-only client for the RevenueCat
 * V2 API. Nothing here touches entities: the webhook function owns persistence so
 * every subscription write goes through one trusted backend path.
 *
 * Two rules shape this module:
 *  - provider state is always read from RevenueCat, never taken from a webhook
 *    payload. The payload only proves that something happened and identifies the
 *    customer;
 *  - a subscription only counts when the provider names its environment and its
 *    status, so sandbox state can never be mistaken for production state.
 */

export const RC_PROJECT_ID = 'projb70671d3';
export const RC_API_BASE = 'https://api.revenuecat.com/v2';
export const RC_ENTITLEMENT_ID = 'instructor_pro';

export type SubscriptionProvider = 'apple' | 'google';
export type RcEnvironment = 'production' | 'sandbox';
export type LocalStatus = 'none' | 'trialing' | 'active' | 'past_due' | 'grace' | 'expired' | 'cancelled';

const BASE44_USER_ID = /^[0-9a-f]{24}$/;
const ANONYMOUS_PREFIX = '$RCAnonymousID:';
const MIN_TIME_MS = Date.UTC(2000, 0, 1);
const MAX_TIME_MS = Date.UTC(2100, 0, 1);

/** Events that carry subscription state worth verifying. TEST is handled apart. */
const SUPPORTED_EVENTS = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'CANCELLATION',
  'UNCANCELLATION',
  'NON_RENEWING_PURCHASE',
  'SUBSCRIPTION_PAUSED',
  'SUBSCRIPTION_EXTENDED',
  'EXPIRATION',
  'BILLING_ISSUE',
  'PRODUCT_CHANGE',
  'REFUND_REVERSED',
  'TRANSFER'
]);

/* -------------------------------------------------------------------------- */
/* Webhook authentication                                                      */
/* -------------------------------------------------------------------------- */

/** Length-independent comparison that does not short-circuit on the first byte. */
export function constantTimeEqual(left: string, right: string): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * RevenueCat sends the configured authorization header value verbatim, so both
 * `Bearer <token>` and a bare token are accepted. Only the token is compared.
 */
export function bearerToken(header: string | null | undefined): string | null {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

export function verifyWebhookAuthorization(
  header: string | null | undefined,
  secret: string | null | undefined
): { ok: boolean; reason: string } {
  const configured = typeof secret === 'string' ? secret.trim() : '';
  if (!configured) return { ok: false, reason: 'webhook_secret_missing' };
  const token = authorizationToken(header);
  if (!token) return { ok: false, reason: 'missing_authorization' };
  if (!constantTimeEqual(token, secret.trim())) return { ok: false, reason: 'invalid_authorization' };
  return { ok: true, reason: 'authorized' };
}

function authorizationToken(header: string | null): string | null {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const bearer = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (bearer) {
    const token = bearer[1].trim();
    return token || null;
  }
  // RevenueCat sends the configured value verbatim, so a raw token is accepted
  // only when it is exactly what the secret holds.
  return trimmed;
}

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

export function isBase44UserId(value: unknown): value is string {
  return typeof value === 'string' && BASE44_USER_ID.test(value);
}

/**
 * The RevenueCat App User ID must be the immutable Base44 user id. An anonymous
 * id, or a set of aliases spanning two real accounts, is refused rather than
 * guessed: attributing a purchase to the wrong instructor is worse than refusing
 * the event.
 */
export function resolveEventIdentity(event: any): { userId: string | null; reason: string } {
  const primary = event?.app_user_id;
  if (typeof primary !== 'string' || !primary) return { userId: null, reason: 'missing_identity' };
  if (primary.startsWith(ANONYMOUS_PREFIX)) return { userId: null, reason: 'anonymous_identity' };
  if (!isBase44UserId(primary)) return { userId: null, reason: 'invalid_identity' };

  const original = event?.original_app_user_id;
  if (typeof original === 'string' && original && !original.startsWith(ANONYMOUS_PREFIX)) {
    if (original !== primary) return { userId: null, reason: 'ambiguous_identity' };
  }

  const aliases = Array.isArray(event?.aliases) ? event.aliases : [];
  for (const alias of aliases) {
    if (typeof alias !== 'string' || !alias) continue;
    if (alias.startsWith(ANONYMOUS_PREFIX)) continue;
    if (alias !== primary) return { userId: null, reason: 'ambiguous_identity' };
  }

  return { userId: primary, reason: 'ok' };
}

/* -------------------------------------------------------------------------- */
/* Events                                                                      */
/* -------------------------------------------------------------------------- */

export function eventTypeOf(event: any): string | null {
  const type = event?.type;
  return typeof type === 'string' && type.trim() ? type.trim().toUpperCase() : null;
}

export function isSupportedEvent(type: string | null): boolean {
  return !!type && SUPPORTED_EVENTS.has(type);
}

/** Event time in ms, from the provider payload only. Never a local clock. */
export function eventTimestampMs(event: any): number | null {
  const raw = event?.event_timestamp_ms;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  const ms = value > 1e11 ? value : value * 1000;
  return ms >= MIN_TIME_MS && ms <= MAX_TIME_MS ? ms : null;
}

export function environmentOf(event: any): RcEnvironment | null {
  const raw = typeof event?.environment === 'string' ? event.environment.trim().toLowerCase() : '';
  if (raw === 'production' || raw === 'sandbox') return raw;
  return null;
}

/* -------------------------------------------------------------------------- */
/* Products                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Apple products that grant Instructor Pro. Google Play is prepared but inactive:
 * its products and app do not exist yet, so any Play Store identifier is refused
 * instead of being mapped to a guess.
 */
const APPLE_PRODUCTS: Record<string, { billingPeriod: 'monthly' | 'yearly' }> = {
  'com.tacholator.app.instructorpro.monthly': { billingPeriod: 'monthly' },
  'com.tacholator.app.instructorpro.yearly': { billingPeriod: 'yearly' }
};

export const GOOGLE_PLAY_ENABLED = false;

const GOOGLE_PRODUCTS: Record<string, { billingPeriod: 'monthly' | 'yearly' }> = {};

export function normalizeStore(value: unknown): 'app_store' | 'play_store' | 'other' | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase().replace(/-/g, '_');
  if (!raw) return null;
  if (raw === 'app_store' || raw === 'apple' || raw === 'ios') return 'app_store';
  if (raw === 'play_store' || raw === 'google' || raw === 'android') return 'play_store';
  return 'other';
}

export function resolvePlan(
  storeIdentifier: unknown,
  store: unknown
): { provider: SubscriptionProvider; billingPeriod: 'monthly' | 'yearly' } | null {
  if (typeof storeIdentifier !== 'string' || !storeIdentifier.trim()) return null;
  const identifier = storeIdentifier.trim();
  const normalized = normalizeStore(store);
  if (normalized === 'app_store') {
    const plan = APPLE_PRODUCTS[identifier];
    return plan ? { provider: 'apple', billingPeriod: plan.billingPeriod } : null;
  }
  if (normalized === 'play_store') {
    if (!GOOGLE_PLAY_ENABLED) return null;
    const plan = GOOGLE_PRODUCTS[identifier];
    return plan ? { provider: 'google', billingPeriod: plan.billingPeriod } : null;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Status                                                                      */
/* -------------------------------------------------------------------------- */

const APPLE_STATUS: Record<string, { providerStatus: string; status: LocalStatus }> = {
  active: { providerStatus: 'active', status: 'active' },
  trialing: { providerStatus: 'trialing', status: 'trialing' },
  in_grace_period: { providerStatus: 'billing_grace_period', status: 'grace' },
  in_billing_retry: { providerStatus: 'billing_retry', status: 'past_due' },
  expired: { providerStatus: 'expired', status: 'expired' },
  revoked: { providerStatus: 'revoked', status: 'expired' },
  canceled: { providerStatus: 'canceled', status: 'cancelled' },
  paused: { providerStatus: 'paused', status: 'expired' }
};

const GOOGLE_STATUS: Record<string, { providerStatus: string; status: LocalStatus }> = {
  active: { providerStatus: 'active', status: 'active' },
  trialing: { providerStatus: 'trialing', status: 'trialing' },
  in_grace_period: { providerStatus: 'in_grace_period', status: 'grace' },
  in_billing_retry: { providerStatus: 'on_hold', status: 'past_due' },
  on_hold: { providerStatus: 'on_hold', status: 'past_due' },
  paused: { providerStatus: 'paused', status: 'expired' },
  expired: { providerStatus: 'expired', status: 'expired' },
  canceled: { providerStatus: 'canceled', status: 'cancelled' },
  pending: { providerStatus: 'pending', status: 'none' },
  pending_purchase_canceled: { providerStatus: 'pending_purchase_canceled', status: 'expired' }
};

/**
 * The raw provider status is stored as reported. An unrecognised status is kept
 * verbatim and paired with a local status that cannot grant access, so an unknown
 * state is refused rather than coerced into a known one.
 */
export function mapProviderStatus(
  provider: SubscriptionProvider,
  rawStatus: unknown
): { providerStatus: string; status: LocalStatus } {
  const key = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  const table = provider === 'apple' ? APPLE_STATUS : GOOGLE_STATUS;
  const mapped = key ? table[key] : undefined;
  if (mapped) return { ...mapped };
  return { providerStatus: key || 'unknown', status: 'none' };
}

/* -------------------------------------------------------------------------- */
/* Timestamps                                                                  */
/* -------------------------------------------------------------------------- */

/** Accepts ISO strings, Unix seconds or Unix milliseconds, with plausibility bounds. */
export function parseTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e11 ? value : value * 1000;
    return ms >= MIN_TIME_MS && ms <= MAX_TIME_MS ? new Date(ms).toISOString() : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return parseTimestamp(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Normalisation                                                               */
/* -------------------------------------------------------------------------- */

export interface VerifiedSubscription {
  provider: SubscriptionProvider;
  providerSubscriptionId: string;
  providerProductId: string;
  environment: RcEnvironment;
  providerStatus: string;
  status: LocalStatus;
  billingPeriod: 'monthly' | 'yearly';
  currentPeriodStartAt: string | null;
  currentPeriodEndAt: string | null;
  entitlementEndAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  trialEndAt: string | null;
  trialConsumedAt: string | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Turns one RevenueCat V2 subscription into the fields this app stores. Returns
 * null for anything it cannot attribute: unknown product, unknown store, missing
 * environment or missing subscription identity.
 */
export function normalizeSubscription(raw: any): VerifiedSubscription | null {
  if (!raw || typeof raw !== 'object') return null;

  const providerProductId = text(raw?.product?.store_identifier) ?? text(raw?.product_id);
  const plan = resolvePlan(providerProductId, raw?.store ?? raw?.store_id);
  if (!plan || !providerProductId) return null;

  const environmentRaw = text(raw?.environment)?.toLowerCase();
  const environment: RcEnvironment | null =
    environmentRaw === 'production' ? 'production' : environmentRaw === 'sandbox' ? 'sandbox' : null;
  if (!environment) return null;

  const providerSubscriptionId = text(raw?.store_subscription_identifier) ?? text(raw?.id);
  if (!providerSubscriptionId) return null;

  const { providerStatus, status } = mapProviderStatus(plan.provider, raw?.status);

  const currentPeriodStartAt = parseTimestamp(raw?.current_period_start_at ?? raw?.starts_at);
  const currentPeriodEndAt = parseTimestamp(
    raw?.current_period_end_at ?? raw?.expires_at ?? raw?.ends_at
  );

  const autoRenewal = text(raw?.auto_renewal_status)?.toLowerCase();
  const cancelAtPeriodEnd =
    status === 'cancelled' || autoRenewal === 'will_not_renew' || autoRenewal === 'will_pause';

  const trialEndAt = parseTimestamp(raw?.trial_ends_at);
  const trialConsumedAt =
    status === 'trialing'
      ? parseTimestamp(raw?.trial_starts_at) ?? parseTimestamp(raw?.starts_at) ?? currentPeriodStartAt
      : null;

  return {
    provider: plan.provider,
    providerSubscriptionId,
    providerProductId,
    environment,
    providerStatus,
    status,
    billingPeriod: plan.billingPeriod,
    currentPeriodStartAt,
    currentPeriodEndAt,
    // Access is always bounded by the provider's own period end, so a scheduled
    // cancellation keeps its paid time and a lapsed period cannot run on.
    entitlementEndAt: parseTimestamp(raw?.current_period_end_at ?? raw?.expires_at ?? raw?.ends_at),
    cancelAtPeriodEnd,
    cancelledAt: cancelAtPeriodEnd ? parseTimestamp(raw?.cancelled_at) : null,
    trialEndAt,
    trialConsumedAt
  };
}

/* -------------------------------------------------------------------------- */
/* Read-only API client                                                        */
/* -------------------------------------------------------------------------- */

export interface VerificationResult {
  ok: boolean;
  status: number;
  error?: string;
  subscriptions: VerifiedSubscription[];
  rejected: number;
}

/**
 * Reads the customer's subscriptions from RevenueCat V2 and keeps only those in
 * the requested environment. A 404 means RevenueCat has no such customer, which
 * is a valid empty result rather than a failure.
 */
export async function verifyUserSubscriptions(options: {
  apiKey: string;
  userId: string;
  environment: RcEnvironment;
  projectId?: string;
  fetchImpl?: typeof fetch;
}): Promise<VerificationResult> {
  const { apiKey, userId, environment } = options;
  const projectId = options.projectId ?? RC_PROJECT_ID;
  const doFetch = options.fetchImpl ?? fetch;

  if (!apiKey) return { ok: false, status: 0, error: 'api_key_missing', subscriptions: [], rejected: 0 };
  if (!isBase44UserId(userId)) return { ok: false, status: 0, error: 'invalid_user_id', subscriptions: [], rejected: 0 };

  const url = `${RC_API_BASE}/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(userId)}/subscriptions?limit=50`;

  let response: Response;
  try {
    response = await doFetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
    });
  } catch {
    return { ok: false, status: 0, error: 'revenuecat_unreachable', subscriptions: [], rejected: 0 };
  }

  if (response.status === 404) return { ok: true, status: 404, subscriptions: [], rejected: 0 };
  if (!response.ok) {
    return { ok: false, status: response.status, error: 'revenuecat_api_error', subscriptions: [], rejected: 0 };
  }

  let body: any = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, status: response.status, error: 'revenuecat_invalid_json', subscriptions: [], rejected: 0 };
  }

  const items = Array.isArray(body?.items) ? body.items : [];
  const normalized = items.map(normalizeSubscription);
  const subscriptions = normalized.filter(
    (item): item is VerifiedSubscription => !!item && item.environment === environment
  );

  return {
    ok: true,
    status: response.status,
    subscriptions,
    rejected: normalized.filter((item) => item === null).length
  };
}

/* -------------------------------------------------------------------------- */
/* Persistence payload and replay safety                                       */
/* -------------------------------------------------------------------------- */

export interface RecordMeta {
  verifiedAt: string;
  eventId: string | null;
  eventAtMs: number | null;
}

/** Builds the UserSubscription payload. Absent values are omitted, never cleared. */
export function buildSubscriptionRecord(
  userId: string,
  subscription: VerifiedSubscription,
  meta: RecordMeta
): Record<string, any> {
  const payload: Record<string, any> = {
    userId,
    status: subscription.status,
    billingPeriod: subscription.billingPeriod,
    provider: subscription.provider,
    providerSubscriptionId: subscription.providerSubscriptionId,
    providerProductId: subscription.providerProductId,
    environment: subscription.environment,
    providerStatus: subscription.providerStatus,
    lastVerifiedAt: meta.verifiedAt,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd
  };

  if (subscription.currentPeriodStartAt) payload.currentPeriodStartAt = subscription.currentPeriodStartAt;
  if (subscription.currentPeriodEndAt) payload.currentPeriodEndAt = subscription.currentPeriodEndAt;
  if (subscription.entitlementEndAt) payload.entitlementEndAt = subscription.entitlementEndAt;
  if (subscription.cancelledAt) payload.cancelledAt = subscription.cancelledAt;
  if (subscription.trialEndAt) payload.trialEndAt = subscription.trialEndAt;
  // A consumed trial is recorded once and never cleared, so it cannot be reused.
  if (subscription.trialConsumedAt) payload.trialConsumedAt = subscription.trialConsumedAt;
  if (subscription.status === 'expired') payload.expiredAt = subscription.entitlementEndAt ?? meta.verifiedAt;

  if (meta.eventId) payload.providerEventId = meta.eventId;
  if (meta.eventAtMs !== null) payload.providerEventAt = new Date(meta.eventAtMs).toISOString();

  return payload;
}

/**
 * Decides whether an event may overwrite a stored record. Verification always
 * reads current provider state, so an older or repeated event is skipped rather
 * than allowed to move the stored marker backwards.
 *
 * This is idempotent per record, not an atomic transaction: two concurrent
 * deliveries of different events for one subscription can both pass this check.
 */
export function shouldApplyEvent(
  incoming: { eventAtMs: number | null; eventId: string | null },
  existing: { providerEventId?: string | null; providerEventAt?: string | null } | null
): { apply: boolean; reason: string } {
  if (!existing) return { apply: true, reason: 'new_record' };

  if (incoming.eventId && existing.providerEventId && incoming.eventId === existing.providerEventId) {
    return { apply: false, reason: 'duplicate_event' };
  }

  const existingAt = existing.providerEventAt ? Date.parse(existing.providerEventAt) : NaN;
  if (incoming.eventAtMs !== null && Number.isFinite(existingAt) && incoming.eventAtMs < existingAt) {
    return { apply: false, reason: 'stale_event' };
  }

  return { apply: true, reason: 'apply' };
}