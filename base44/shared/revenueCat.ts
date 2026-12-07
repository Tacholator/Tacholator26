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

// Verified RevenueCat V2 product mappings for the Apple application.
const APPLE_REVENUECAT_PRODUCT_IDS: Record<string, string> = {
  'prod06b0edbc6a': 'com.tacholator.app.instructorpro.monthly',
  'prod4fb29abc46': 'com.tacholator.app.instructorpro.yearly'
};

function resolveStoreProductIdentifier(raw: any): string | null {
  const embedded = text(raw?.product?.store_identifier);
  const productId = text(raw?.product_id);
  const store = normalizeStore(raw?.store ?? raw?.store_id);

  if (store !== 'app_store') {
    return embedded ?? productId;
  }

  const mapped = productId &&
    Object.prototype.hasOwnProperty.call(
      APPLE_REVENUECAT_PRODUCT_IDS, productId
    )
    ? APPLE_REVENUECAT_PRODUCT_IDS[productId]
    : null;

  if (embedded && productId) {
    if (mapped && mapped !== embedded) return null;
    if (!mapped && productId !== embedded) return null;
  }

  return mapped ?? embedded ?? productId;
}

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
    const plan = Object.prototype.hasOwnProperty.call(
      APPLE_PRODUCTS, identifier
    ) ? APPLE_PRODUCTS[identifier] : undefined;
    return plan ? { provider: 'apple', billingPeriod: plan.billingPeriod } : null;
  }
  if (normalized === 'play_store') {
    if (!GOOGLE_PLAY_ENABLED) return null;
    const plan = Object.prototype.hasOwnProperty.call(
      GOOGLE_PRODUCTS, identifier
    ) ? GOOGLE_PRODUCTS[identifier] : undefined;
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
  const mapped = key &&
    Object.prototype.hasOwnProperty.call(table, key)
      ? table[key]
      : undefined;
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
  providerGivesAccess?: boolean;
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

  const providerProductId = resolveStoreProductIdentifier(raw);
  const plan = resolvePlan(providerProductId, raw?.store ?? raw?.store_id);
  if (!plan || !providerProductId) return null;

  const environmentRaw = text(raw?.environment)?.toLowerCase();
  const environment: RcEnvironment | null =
    environmentRaw === 'production' ? 'production' : environmentRaw === 'sandbox' ? 'sandbox' : null;
  if (!environment) return null;

  const providerSubscriptionId = text(raw?.store_subscription_identifier) ?? text(raw?.id);
  if (!providerSubscriptionId) return null;

  const { providerStatus, status } = mapProviderStatus(plan.provider, raw?.status);

  const providerGivesAccess =
    Object.prototype.hasOwnProperty.call(raw, 'gives_access')
      ? raw.gives_access === true
      : undefined;

  const currentPeriodStartAt = parseTimestamp(raw?.current_period_starts_at ?? raw?.current_period_start_at ?? raw?.starts_at);
  const currentPeriodEndAt = parseTimestamp(
    raw?.current_period_ends_at ?? raw?.current_period_end_at ?? raw?.expires_at ?? raw?.ends_at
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
    ...(providerGivesAccess !== undefined
      ? { providerGivesAccess }
      : {}),
    status,
    billingPeriod: plan.billingPeriod,
    currentPeriodStartAt,
    currentPeriodEndAt,
    // Access is always bounded by the provider's own period end, so a scheduled
    // cancellation keeps its paid time and a lapsed period cannot run on.
    entitlementEndAt: parseTimestamp(raw?.current_period_ends_at ?? raw?.current_period_end_at ?? raw?.expires_at ?? raw?.ends_at),
    cancelAtPeriodEnd,
    cancelledAt: cancelAtPeriodEnd ? parseTimestamp(raw?.cancelled_at) : null,
    trialEndAt,
    trialConsumedAt
  };
}

/* -------------------------------------------------------------------------- */
/* Read-only API client                                                        */
/* -------------------------------------------------------------------------- */

export type SubscriptionClassification =
  | {
      kind: 'accepted';
      subscription: VerifiedSubscription;
    }
  | {
      kind: 'excluded';
      reason: 'different_environment';
    }
  | {
      kind: 'rejected';
      reason:
        | 'invalid_record'
        | 'unknown_environment'
        | 'missing_product'
        | 'unsupported_store'
        | 'google_play_disabled'
        | 'unknown_product'
        | 'missing_subscription_identity'
        | 'normalization_failed';
    };

/**
 * Distinguishes intentionally excluded records from records
 * that cannot be reliably attributed to a supported subscription.
 */
export function classifySubscription(
  raw: any,
  environment: RcEnvironment
): SubscriptionClassification {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { kind: 'rejected', reason: 'invalid_record' };
  }

  const rawEnvironment = text(raw.environment)?.toLowerCase();

  if (rawEnvironment !== 'production' && rawEnvironment !== 'sandbox') {
    return { kind: 'rejected', reason: 'unknown_environment' };
  }

  if (rawEnvironment !== environment) {
    return { kind: 'excluded', reason: 'different_environment' };
  }

  const productId =
    resolveStoreProductIdentifier(raw);

  if (!productId) {
    return { kind: 'rejected', reason: 'missing_product' };
  }

  const store = normalizeStore(raw.store ?? raw.store_id);

  if (store !== 'app_store' && store !== 'play_store') {
    return { kind: 'rejected', reason: 'unsupported_store' };
  }

  if (store === 'play_store' && !GOOGLE_PLAY_ENABLED) {
    return { kind: 'rejected', reason: 'google_play_disabled' };
  }

  const products =
    store === 'app_store' ? APPLE_PRODUCTS : GOOGLE_PRODUCTS;

  if (!Object.prototype.hasOwnProperty.call(products, productId)) {
    return { kind: 'rejected', reason: 'unknown_product' };
  }

  const subscriptionId =
    text(raw.store_subscription_identifier) ?? text(raw.id);

  if (!subscriptionId) {
    return {
      kind: 'rejected',
      reason: 'missing_subscription_identity'
    };
  }

  const subscription = normalizeSubscription(raw);

  if (!subscription) {
    return { kind: 'rejected', reason: 'normalization_failed' };
  }

  return { kind: 'accepted', subscription };
}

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
export interface RevenueCatPurchaseEligibility {
  eligible: boolean;
  reason: string;
}

/**
 * Purchase eligibility is deliberately stricter than access eligibility.
 * A denied entitlement does not necessarily mean a new purchase is safe.
 *
 * This helper evaluates RevenueCat only. Stripe and outstanding checkout
 * attempts must be checked separately before authorizing a purchase.
 */
export function resolveRevenueCatPurchaseEligibility(
  verification: VerificationResult,
  now: Date = new Date()
): RevenueCatPurchaseEligibility {
  const deny = (reason: string): RevenueCatPurchaseEligibility => ({
    eligible: false,
    reason
  });

  const nowMs = now.getTime();

  if (!Number.isFinite(nowMs)) {
    return deny('invalid_verification_time');
  }

  if (!verification || verification.ok !== true) {
    return deny('revenuecat_verification_unavailable');
  }

  // A generic 404 has not yet been established as authoritative
  // evidence that the customer has no subscription.
  if (verification.status !== 200) {
    return deny('revenuecat_unconfirmed_response');
  }

  if (verification.rejected !== 0) {
    return deny('revenuecat_incomplete_verification');
  }

  if (!Array.isArray(verification.subscriptions)) {
    return deny('revenuecat_invalid_subscriptions');
  }

  for (const subscription of verification.subscriptions) {
    if (!subscription || typeof subscription !== 'object') {
      return deny('revenuecat_invalid_subscription');
    }

    if (
      subscription.provider !== 'apple' &&
      subscription.provider !== 'google'
    ) {
      return deny('revenuecat_unknown_provider');
    }

    const status = subscription.providerStatus;

    switch (status) {
      case 'active':
      case 'trialing':
      case 'billing_grace_period':
      case 'in_grace_period':
      case 'billing_retry':
      case 'on_hold':
      case 'pending':
      case 'paused':
        return deny('revenuecat_existing_subscription');

      case 'canceled': {
        const end = subscription.entitlementEndAt ??
          subscription.currentPeriodEndAt;

        const endMs = typeof end === 'string'
          ? Date.parse(end)
          : NaN;

        if (!Number.isFinite(endMs)) {
          return deny('revenuecat_invalid_period_end');
        }

        if (endMs > nowMs) {
          return deny('revenuecat_remaining_paid_period');
        }

        break;
      }

      case 'expired':
      case 'revoked':
      case 'pending_purchase_canceled':
        break;

      default:
        return deny('revenuecat_unknown_subscription_status');
    }
  }

  return {
    eligible: true,
    reason: 'revenuecat_no_blocking_subscription'
  };
}

export async function verifyUserSubscriptions(options: {
  apiKey: string;
  userId: string;
  environment: RcEnvironment;
  projectId?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<VerificationResult> {
  const { apiKey, userId, environment } = options;
  const projectId = options.projectId ?? RC_PROJECT_ID;
  const doFetch = options.fetchImpl ?? fetch;

  if (!apiKey) return { ok: false, status: 0, error: 'api_key_missing', subscriptions: [], rejected: 0 };
  if (!isBase44UserId(userId)) return { ok: false, status: 0, error: 'invalid_user_id', subscriptions: [], rejected: 0 };

  const url = `${RC_API_BASE}/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(userId)}/subscriptions?limit=50`;

  const initialUrl = new URL(url);
  const visited = new Set<string>();
  const MAX_PAGES = 20;
  const timeoutMs = options.timeoutMs ?? 15000;

  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60000) {
    return {
      ok: false,
      status: 0,
      error: 'revenuecat_invalid_timeout',
      subscriptions: [],
      rejected: 0
    };
  }

  const signal = AbortSignal.timeout(timeoutMs);

  const subscriptions: VerifiedSubscription[] = [];
  let rejected = 0;
  let pageCount = 0;
  let lastStatus = 200;
  let nextUrl: string | null = initialUrl.href;

  const failure = (status: number, error: string): VerificationResult => ({
    ok: false,
    status,
    error,
    subscriptions: [],
    rejected: 0
  });

  while (nextUrl !== null) {
    if (signal.aborted) {
      return failure(0, 'revenuecat_timeout');
    }

    if (pageCount >= MAX_PAGES) {
      return failure(0, 'revenuecat_page_limit');
    }

    if (visited.has(nextUrl)) {
      return failure(0, 'revenuecat_pagination_loop');
    }

    visited.add(nextUrl);
    pageCount++;

    let response: Response;

    try {
      response = await doFetch(nextUrl, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json'
        },
        redirect: 'error',
        signal
      });
    } catch {
      return failure(
        0,
        signal.aborted
          ? 'revenuecat_timeout'
          : 'revenuecat_unreachable'
      );
    }

    if (signal.aborted) {
      return failure(0, 'revenuecat_timeout');
    }

    lastStatus = response.status;

    if (response.status === 404 && pageCount === 1) {
      return {
        ok: true,
        status: 404,
        subscriptions: [],
        rejected: 0
      };
    }

    if (!response.ok) {
      return failure(response.status, 'revenuecat_api_error');
    }

    let body: any;

    try {
      body = await response.json();
    } catch {
      return failure(
        response.status,
        signal.aborted
          ? 'revenuecat_timeout'
          : 'revenuecat_invalid_json'
      );
    }

    if (signal.aborted) {
      return failure(0, 'revenuecat_timeout');
    }

    if (!body || !Array.isArray(body.items)) {
      return failure(response.status, 'revenuecat_invalid_response');
    }

    for (const raw of body.items) {
      const classification = classifySubscription(raw, environment);

      if (classification.kind === 'rejected') {
        rejected++;
        continue;
      }

      if (classification.kind === 'excluded') {
        continue;
      }

      subscriptions.push(classification.subscription);
    }

    const nextPage = body.next_page;

    if (nextPage === null || nextPage === undefined) {
      nextUrl = null;
      continue;
    }

    if (typeof nextPage !== 'string' || !nextPage.trim()) {
      return failure(response.status, 'revenuecat_invalid_pagination');
    }

    let candidate: URL;

    try {
      candidate = new URL(nextPage, initialUrl);
    } catch {
      return failure(response.status, 'revenuecat_invalid_pagination');
    }

    if (
      candidate.protocol !== 'https:' ||
      candidate.origin !== initialUrl.origin ||
      candidate.pathname !== initialUrl.pathname ||
      candidate.username ||
      candidate.password ||
      candidate.hash
    ) {
      return failure(response.status, 'revenuecat_unsafe_pagination');
    }

    nextUrl = candidate.href;
  }

  return {
    ok: true,
    status: lastStatus,
    subscriptions,
    rejected
  };
}

/* -------------------------------------------------------------------------- */
/* Runtime-portable transport and complete-response validation                 */
/* -------------------------------------------------------------------------- */

/**
 * A fetch that behaves the same in every runtime the functions run on.
 *
 * RevenueCat's reader asks for `redirect: 'error'` and a shared AbortSignal,
 * which is not honoured identically everywhere. The same guarantee is kept here
 * explicitly: any redirect is refused, and the request is bounded by its own
 * timeout. The overall verification deadline passed in as the request signal is
 * forwarded, so the whole read shares one budget instead of every page getting a
 * fresh allowance. The underlying failure is recorded for diagnostics only.
 */
export function createRevenueCatFetch(
  timeoutMs: number,
  diagnostics: { error: string | null }
): typeof fetch {
  return (async (url: any, init?: any): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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
  }) as typeof fetch;
}

/**
 * A 404 only means "no such customer" once the credentials and project behind
 * the request are proven valid. Anything else is a configuration failure, an
 * authentication failure, a wrong project id or an outage, and never absence.
 */
export async function probeRevenueCatConfiguration({ apiKey, fetchImpl, timeoutMs }: {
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

export type AuthoritativeRead =
  | { kind: 'verified'; result: VerificationResult }
  | { kind: 'absent'; result: VerificationResult }
  | { kind: 'unavailable'; reason: string };

/**
 * One authoritative read of a customer's subscriptions, shared by purchase
 * eligibility, the webhook and the on-demand refresh.
 *
 * It owns the portable transport and the complete-response safeguards, so all
 * three callers apply the same rules:
 *  - `ok` must be true and the final status must be 200;
 *  - not one item may have been rejected, because a partial read is not proof;
 *  - the subscription list must really be an array;
 *  - a 404 counts as absence only once the credentials and project are proven,
 *    exactly as purchase eligibility already required.
 *
 * Anything else is returned as unavailable, and a caller must not synchronise.
 */
export async function readAuthoritativeSubscriptions({
  apiKey,
  userId,
  environment,
  projectId,
  timeoutMs = 15000,
  fetchImpl
}: {
  apiKey: string;
  userId: string;
  environment: RcEnvironment;
  projectId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<AuthoritativeRead> {
  const diagnostics: { error: string | null } = { error: null };
  const doFetch = fetchImpl ?? createRevenueCatFetch(timeoutMs, diagnostics);

  const describe = (reason: string) => (diagnostics.error ? `${reason}:${diagnostics.error}` : reason);

  const result = await verifyUserSubscriptions({
    apiKey,
    userId,
    environment,
    projectId,
    fetchImpl: doFetch,
    timeoutMs
  });

  if (!result.ok) {
    return { kind: 'unavailable', reason: describe(result.error ?? 'revenuecat_verification_failed') };
  }

  if (result.status === 404) {
    const configuration = await probeRevenueCatConfiguration({ apiKey, fetchImpl: doFetch, timeoutMs });

    if (!configuration.ok) {
      return {
        kind: 'unavailable',
        reason: describe(configuration.reason ?? 'revenuecat_configuration_unverified')
      };
    }

    return { kind: 'absent', result };
  }

  if (result.status !== 200) {
    return { kind: 'unavailable', reason: describe('revenuecat_unexpected_status') };
  }

  if (result.rejected !== 0) {
    return { kind: 'unavailable', reason: describe('revenuecat_rejected_subscriptions') };
  }

  if (!Array.isArray(result.subscriptions)) {
    return { kind: 'unavailable', reason: describe('revenuecat_invalid_response') };
  }

  return { kind: 'verified', result };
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

  if (subscription.providerGivesAccess !== undefined) {
    payload.providerGivesAccess =
      subscription.providerGivesAccess === true;
  }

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
 * Decides whether a verified write may overwrite a stored record. Verification
 * always reads current provider state, so an older or repeated event is skipped
 * rather than allowed to move the stored marker backwards. A write without an
 * event (the on-demand refresh) is ordered by the time its verification began.
 *
 * This is idempotent per record, not an atomic transaction: two concurrent
 * deliveries of different events for one subscription can both pass this check.
 */
export function shouldApplyEvent(
  incoming: { eventAtMs: number | null; eventId: string | null; verifiedAt?: string | null },
  existing: {
    providerEventId?: string | null;
    providerEventAt?: string | null;
    lastVerifiedAt?: string | null;
  } | null
): { apply: boolean; reason: string } {
  if (!existing) return { apply: true, reason: 'new_record' };

  if (incoming.eventId && existing.providerEventId && incoming.eventId === existing.providerEventId) {
    return { apply: false, reason: 'duplicate_event' };
  }

  const existingAt = existing.providerEventAt ? Date.parse(existing.providerEventAt) : NaN;
  if (incoming.eventAtMs !== null && Number.isFinite(existingAt) && incoming.eventAtMs < existingAt) {
    return { apply: false, reason: 'stale_event' };
  }

  // A verification that began before the stored one finished carries older
  // information even when it arrives later, so a slow refresh cannot overwrite a
  // webhook that has already written newer provider state.
  const verifiedAt = incoming.verifiedAt ? Date.parse(incoming.verifiedAt) : NaN;
  const storedVerifiedAt = existing.lastVerifiedAt ? Date.parse(existing.lastVerifiedAt) : NaN;
  if (Number.isFinite(verifiedAt) && Number.isFinite(storedVerifiedAt) && verifiedAt < storedVerifiedAt) {
    return { apply: false, reason: 'stale_verification' };
  }

  return { apply: true, reason: 'apply' };
}