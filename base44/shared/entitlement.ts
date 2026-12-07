/**
 * Provider-independent subscription entitlement resolver.
 *
 * Pure functions only: no network, no entity access and no clock of its own, so
 * the same record set always produces the same verdict for a given instant. The
 * caller supplies the immutable authenticated user id and every subscription
 * record that belongs to that user.
 *
 * Rules, in order:
 *  - a record only counts when it belongs to the authenticated user, targets a
 *    supported provider, and names the environment it was verified in;
 *  - a record only counts when the provider confirmed its status and a real
 *    verification time was written, so an unverified legacy record never grants
 *    access on its own;
 *  - records are grouped by provider, environment and provider subscription
 *    identity, so two distinct subscriptions never overwrite each other while
 *    duplicate representations of one subscription resolve to the newest;
 *  - access is decided from the provider status plus a verified end date, never
 *    from the local status alone;
 *  - past due, unpaid, incomplete, revoked, expired and unknown states never
 *    grant access, and neither does a missing or invalid date;
 *  - a scheduled cancellation keeps access until its confirmed termination date;
 *  - every subscription is evaluated, so one lapsing subscription cannot remove
 *    access another one still grants.
 */

export type Provider = 'stripe' | 'apple' | 'google';
export type EntitlementState = 'valid' | 'expired' | 'none';
export type Environment = 'production' | 'sandbox';

/**
 * How old a verification may be before it is reported as stale. Staleness never
 * grants or removes access on its own: access stays bounded by the verified end
 * date, so an outage cannot extend an entitlement or lock a paying user out.
 */
export const DEFAULT_VERIFICATION_FRESHNESS_MS = 48 * 60 * 60 * 1000;

export interface EntitlementRecord {
  id?: string;
  userId?: string;
  status?: string;
  provider?: string;
  providerStatus?: string;
  providerGivesAccess?: boolean;
  providerSubscriptionId?: string;
  providerProductId?: string;
  environment?: string;
  billingPeriod?: string;
  trialEndAt?: string;
  trialConsumedAt?: string;
  currentPeriodStartAt?: string;
  currentPeriodEndAt?: string;
  graceEndAt?: string;
  entitlementEndAt?: string;
  cancelAtPeriodEnd?: boolean;
  cancelledAt?: string;
  lastVerifiedAt?: string;
  providerEventAt?: string;
  providerEventId?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  updated_date?: string;
  updatedAt?: string;
  created_date?: string;
}

export interface RecordVerdict {
  recordId: string | null;
  provider: Provider | null;
  status: string | null;
  environment: Environment | null;
  subscriptionKey: string | null;
  verified: boolean;
  stale: boolean;
  grantsAccess: boolean;
  endsAt: string | null;
  cancellationScheduled: boolean;
  trial: boolean;
  reason: string;
}

export interface SubscriptionSummary {
  provider: Provider;
  environment: Environment;
  subscriptionKey: string;
  recordId: string | null;
  verified: boolean;
  stale: boolean;
  grantsAccess: boolean;
  status: string | null;
  endsAt: string | null;
  cancellationScheduled: boolean;
  trial: boolean;
  reason: string;
  representations: number;
  productId: string | null;
  currentPeriodStartAt: string | null;
  currentPeriodEndAt: string | null;
  lastVerifiedAt: string | null;
}

export interface ProviderSummary {
  provider: Provider;
  grantsAccess: boolean;
  status: string | null;
  endsAt: string | null;
  cancellationScheduled: boolean;
  trial: boolean;
  reason: string;
  recordId: string | null;
  subscriptions: number;
}

export interface Entitlement {
  userId: string | null;
  state: EntitlementState;
  grantsAccess: boolean;
  provider: Provider | null;
  billingPeriod: string | null;
  productId: string | null;
  endsAt: string | null;
  cancellationScheduled: boolean;
  trial: boolean;
  trialEndsAt: string | null;
  stale: boolean;
  subscriptions: SubscriptionSummary[];
  providers: ProviderSummary[];
  ignored: { recordId: string | null; reason: string }[];
  evaluatedAt: string;
}

/** Provider statuses that can carry access, and everything else we recognise. */
const ACCESS_BY_PROVIDER: Record<Provider, Record<string, 'grant' | 'deny'>> = {
  stripe: {
    active: 'grant',
    trialing: 'grant',
    past_due: 'deny',
    unpaid: 'deny',
    incomplete: 'deny',
    incomplete_expired: 'deny',
    canceled: 'deny',
    paused: 'deny'
  },
  apple: {
    active: 'grant',
    trialing: 'grant',
    // A cancellation keeps the period already paid for: access stays bounded by
    // the verified period end, so this can never outlive what was purchased.
    canceled: 'grant',
    billing_grace_period: 'grant',
    expired: 'deny',
    revoked: 'deny',
    billing_retry: 'deny'
  },
  google: {
    active: 'grant',
    trialing: 'grant',
    canceled: 'grant',
    in_grace_period: 'grant',
    on_hold: 'deny',
    paused: 'deny',
    expired: 'deny',
    pending: 'deny',
    pending_purchase_canceled: 'deny'
  }
};

/** Statuses whose end date is the trial end rather than a paid period end. */
const TRIAL_STATUSES: Record<Provider, string[]> = {
  stripe: ['trialing'],
  apple: ['trialing'],
  google: ['trialing']
};

/** Statuses whose end date is an explicit provider grace end. */
const GRACE_STATUSES: Record<Provider, string[]> = {
  stripe: [],
  apple: ['billing_grace_period'],
  google: ['in_grace_period']
};

/**
 * Legacy records predate the provider fields, so their local status can still be
 * reported. `grace` is deliberately not mapped to a provider status: a local
 * grace flag is not verified provider state.
 */
const LOCAL_STATUS_MAP: Record<string, string> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  grace: 'grace',
  cancelled: 'canceled',
  canceled: 'canceled',
  expired: 'expired',
  none: 'none'
};

/**
 * Reasons that remove a record from evaluation entirely: it is not the user's,
 * not a supported provider, not attributable to an environment, or not verified
 * provider state. Unverified records are reported so reconciliation can see
 * them, but they never take part in the access decision.
 */
const EXCLUDED_REASONS = [
  'invalid_record',
  'user_mismatch',
  'unsupported_provider',
  'unknown_environment',
  'environment_unverified',
  'sandbox',
  'unverified_no_provider_state',
  'unverified_no_verification_time'
];

export function parseTime(value: unknown): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeProviderStatus(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.startsWith('subscription_state_')) {
    normalized = normalized.slice('subscription_state_'.length);
  }
  return normalized || null;
}

function firstTime(values: unknown[]): number | null {
  for (const value of values) {
    const parsed = parseTime(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function toIso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function resolveProvider(record: EntitlementRecord): Provider | null {
  const raw = typeof record.provider === 'string' ? record.provider.trim().toLowerCase() : '';
  if (!raw) return 'stripe';
  if (raw === 'stripe' || raw === 'apple' || raw === 'google') return raw;
  return null;
}

function normalizeEnvironment(value: unknown): Environment | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'production' || normalized === 'live') return 'production';
  if (normalized === 'sandbox' || normalized === 'test') return 'sandbox';
  return null;
}

function resolveStatus(record: EntitlementRecord): string | null {
  const providerStatus = normalizeProviderStatus(record.providerStatus);
  if (providerStatus) return providerStatus;
  const local = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
  if (!local) return null;
  return normalizeProviderStatus(LOCAL_STATUS_MAP[local]) || local;
}

/** Provider subscription identity, falling back to the legacy Stripe field. */
export function subscriptionKeyOf(record: EntitlementRecord): string | null {
  const candidates = [record.providerSubscriptionId, record.stripeSubscriptionId];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

/** A record is verified only with a provider status and a real verification time. */
function isVerified(record: EntitlementRecord): boolean {
  return !!normalizeProviderStatus(record.providerStatus) && parseTime(record.lastVerifiedAt) !== null;
}

/**
 * Ordering of representations of one subscription: a verified record always
 * outranks an unverified one, then the newest provider event wins. This is what
 * lets a newer verified revocation invalidate an older active representation
 * while an unverified legacy row can never invalidate verified state.
 */
function compareRepresentation(
  a: { record: EntitlementRecord; verdict: RecordVerdict },
  b: { record: EntitlementRecord; verdict: RecordVerdict }
): number {
  if (a.verdict.verified !== b.verdict.verified) return a.verdict.verified ? 1 : -1;

  const leftEvent = firstTime([a.record.providerEventAt, a.record.lastVerifiedAt]);
  const rightEvent = firstTime([b.record.providerEventAt, b.record.lastVerifiedAt]);
  if ((leftEvent === null) !== (rightEvent === null)) return leftEvent === null ? -1 : 1;
  if (leftEvent !== null && rightEvent !== null && leftEvent !== rightEvent) return leftEvent - rightEvent;

  const leftTouched = firstTime([a.record.updated_date, a.record.updatedAt, a.record.created_date]);
  const rightTouched = firstTime([b.record.updated_date, b.record.updatedAt, b.record.created_date]);
  if ((leftTouched === null) !== (rightTouched === null)) return leftTouched === null ? -1 : 1;
  if (leftTouched !== null && rightTouched !== null && leftTouched !== rightTouched) {
    return leftTouched - rightTouched;
  }

  const leftId = String(a.record.id || '');
  const rightId = String(b.record.id || '');
  if (leftId === rightId) return 0;
  return leftId > rightId ? 1 : -1;
}

export function evaluateRecord(
  record: EntitlementRecord,
  options: {
    userId?: string | null;
    now?: Date | number | string;
    environment?: Environment;
    verificationFreshnessMs?: number;
  } = {}
): RecordVerdict {
  const nowMs = parseTime(options.now) ?? Date.now();
  const target = options.environment || 'production';
  const freshnessMs = options.verificationFreshnessMs ?? DEFAULT_VERIFICATION_FRESHNESS_MS;
  const userId = options.userId || null;

  const base: RecordVerdict = {
    recordId: record && record.id ? String(record.id) : null,
    provider: null,
    status: null,
    environment: null,
    subscriptionKey: null,
    verified: false,
    stale: false,
    grantsAccess: false,
    endsAt: null,
    cancellationScheduled: false,
    trial: false,
    reason: 'invalid_record'
  };

  if (!record || typeof record !== 'object') return base;
  if (!userId || record.userId !== userId) return { ...base, reason: 'user_mismatch' };

  const provider = resolveProvider(record);
  if (!provider) return { ...base, reason: 'unsupported_provider' };

  // A missing environment is not evidence of production. Only a record that
  // names the environment it was verified in may grant access.
  const rawEnvironment = typeof record.environment === 'string' ? record.environment.trim() : '';
  const environment = normalizeEnvironment(record.environment);
  if (!rawEnvironment) return { ...base, provider, reason: 'environment_unverified' };
  if (!environment) return { ...base, provider, reason: 'unknown_environment' };
  if (target === 'production' && environment === 'sandbox') {
    return { ...base, provider, environment, reason: 'sandbox' };
  }

  const status = resolveStatus(record);
  const subscriptionKey = subscriptionKeyOf(record);
  if (!status || status === 'none') {
    return { ...base, provider, environment, subscriptionKey, reason: 'no_plan' };
  }

  const providerStatus = normalizeProviderStatus(record.providerStatus);
  if (!providerStatus) {
    return {
      ...base,
      provider,
      environment,
      status,
      subscriptionKey,
      reason: 'unverified_no_provider_state'
    };
  }

  const verifiedAt = parseTime(record.lastVerifiedAt);
  if (verifiedAt === null) {
    return {
      ...base,
      provider,
      environment,
      status,
      subscriptionKey,
      reason: 'unverified_no_verification_time'
    };
  }

  const stale = nowMs - verifiedAt > freshnessMs;
  const verifiedBase = { ...base, provider, environment, status, subscriptionKey, verified: true, stale };

  const rule = ACCESS_BY_PROVIDER[provider][status];
  if (!rule) {
    return {
      ...verifiedBase,
      reason: status === 'grace' ? 'grace_unverified' : 'unknown_status'
    };
  }

  const trial = TRIAL_STATUSES[provider].includes(status);
  const grace = GRACE_STATUSES[provider].includes(status);
  const endsAtMs = trial
    ? firstTime([record.trialEndAt, record.entitlementEndAt])
    : grace
      ? firstTime([record.graceEndAt, record.entitlementEndAt, record.currentPeriodEndAt])
      : firstTime([record.entitlementEndAt, record.currentPeriodEndAt]);

  const cancellationScheduled = record.cancelAtPeriodEnd === true;

  if (endsAtMs === null) {
    return { ...verifiedBase, trial, cancellationScheduled, reason: 'missing_dates' };
  }

  const endsAt = toIso(endsAtMs);
  if (rule === 'deny') {
    return { ...verifiedBase, trial, endsAt, cancellationScheduled, reason: `status_${status}` };
  }

  if (
    (provider === 'apple' || provider === 'google') &&
    record.providerGivesAccess !== undefined &&
    record.providerGivesAccess !== true
  ) {
    return {
      ...verifiedBase,
      trial,
      endsAt,
      cancellationScheduled,
      reason: 'provider_access_denied'
    };
  }

  if (endsAtMs <= nowMs) {
    return {
      ...verifiedBase,
      trial,
      endsAt,
      cancellationScheduled,
      reason: trial ? 'trial_ended' : 'period_ended'
    };
  }

  return {
    ...verifiedBase,
    trial,
    endsAt,
    cancellationScheduled,
    grantsAccess: true,
    reason: 'verified_access'
  };
}

export function resolveEntitlement({
  userId = null,
  records = [],
  now = new Date(),
  environment = 'production',
  verificationFreshnessMs = DEFAULT_VERIFICATION_FRESHNESS_MS
}: {
  userId?: string | null;
  records?: EntitlementRecord[];
  now?: Date | number | string;
  environment?: Environment;
  verificationFreshnessMs?: number;
} = {}): Entitlement {
  const nowMs = parseTime(now) ?? Date.now();
  const list = Array.isArray(records) ? records : [];
  const options = { userId, now: nowMs, environment, verificationFreshnessMs };

  const entries = list.map((record) => ({
    record,
    verdict: evaluateRecord(record, options)
  }));

  const ignored = entries
    .filter(({ verdict }) => EXCLUDED_REASONS.includes(verdict.reason))
    .map(({ verdict }) => ({ recordId: verdict.recordId, reason: verdict.reason }));

  // Group by provider, environment and subscription identity: distinct
  // subscriptions stay independent, duplicates of one subscription collapse to
  // its most authoritative representation.
  const groups = new Map<string, { record: EntitlementRecord; verdict: RecordVerdict; count: number }>();
  for (const entry of entries) {
    const { verdict } = entry;
    if (!verdict.provider || EXCLUDED_REASONS.includes(verdict.reason)) continue;
    const key = `${verdict.provider}|${verdict.environment}|${verdict.subscriptionKey || 'unidentified'}`;
    const current = groups.get(key);
    if (!current) {
      groups.set(key, { ...entry, count: 1 });
      continue;
    }
    const count = current.count + 1;
    if (compareRepresentation(entry, current) > 0) {
      groups.set(key, { ...entry, count });
    } else {
      groups.set(key, { ...current, count });
    }
  }

  const subscriptions: SubscriptionSummary[] = [...groups.entries()]
    .map(([key, group]) => ({
      provider: group.verdict.provider as Provider,
      environment: group.verdict.environment as Environment,
      subscriptionKey: group.verdict.subscriptionKey || 'unidentified',
      recordId: group.verdict.recordId,
      verified: group.verdict.verified,
      stale: group.verdict.stale,
      grantsAccess: group.verdict.grantsAccess,
      status: group.verdict.status,
      endsAt: group.verdict.endsAt,
      cancellationScheduled: group.verdict.cancellationScheduled,
      trial: group.verdict.trial,
      reason: group.verdict.reason,
      representations: group.count,
      productId: group.verdict.verified &&
        typeof group.record.providerProductId === 'string'
        ? group.record.providerProductId
        : null,
      currentPeriodStartAt: group.verdict.verified
        ? toIso(parseTime(group.record.currentPeriodStartAt))
        : null,
      currentPeriodEndAt: group.verdict.verified
        ? toIso(parseTime(group.record.currentPeriodEndAt))
        : null,
      lastVerifiedAt: group.verdict.verified
        ? toIso(parseTime(group.record.lastVerifiedAt))
        : null,
      groupKey: key
    }))
    .sort((a, b) => (a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0))
    .map(({ groupKey, ...summary }) => summary);

  const granting = [...groups.values()]
    .filter(({ verdict }) => verdict.grantsAccess)
    .sort((a, b) => {
      const left = parseTime(a.verdict.endsAt) ?? 0;
      const right = parseTime(b.verdict.endsAt) ?? 0;
      if (left !== right) return right - left;
      const aKey = `${a.verdict.provider}|${a.verdict.subscriptionKey}`;
      const bKey = `${b.verdict.provider}|${b.verdict.subscriptionKey}`;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });

  const winner = granting[0] || null;

  // One rollup per provider, for callers that only need the provider verdict.
  const rollups = new Map<Provider, ProviderSummary>();

  for (const { verdict } of groups.values()) {
    const provider = verdict.provider as Provider;
    const current = rollups.get(provider);

    if (!current) {
      const initialSummary: ProviderSummary = {
        provider: provider,
        grantsAccess: verdict.grantsAccess,
        status: verdict.status,
        endsAt: verdict.endsAt,
        cancellationScheduled: verdict.cancellationScheduled,
        trial: verdict.trial,
        reason: verdict.reason,
        recordId: verdict.recordId,
        subscriptions: 1
      };

      rollups.set(provider, initialSummary);
      continue;
    }

    const currentEnd = parseTime(current.endsAt) ?? 0;
    const candidateEnd = parseTime(verdict.endsAt) ?? 0;

    const better =
      verdict.grantsAccess && !current.grantsAccess
        ? true
        : verdict.grantsAccess === current.grantsAccess &&
          candidateEnd > currentEnd;

    const updatedSummary: ProviderSummary = {
      provider: provider,
      grantsAccess: better
        ? verdict.grantsAccess
        : current.grantsAccess,
      status: better
        ? verdict.status
        : current.status,
      endsAt: better
        ? verdict.endsAt
        : current.endsAt,
      cancellationScheduled: better
        ? verdict.cancellationScheduled
        : current.cancellationScheduled,
      trial: better
        ? verdict.trial
        : current.trial,
      reason: better
        ? verdict.reason
        : current.reason,
      recordId: better
        ? verdict.recordId
        : current.recordId,
      subscriptions: current.subscriptions + 1
    };

    rollups.set(provider, updatedSummary);
  }

  const providers = [...rollups.values()].sort((a, b) =>
    a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0
  );

  const meaningful = subscriptions.filter((subscription) => subscription.reason !== 'no_plan');
  const state: EntitlementState = winner ? 'valid' : meaningful.length ? 'expired' : 'none';

  return {
    userId,
    state,
    grantsAccess: state === 'valid',
    provider: winner ? (winner.verdict.provider as Provider) : null,
    billingPeriod: winner && typeof winner.record.billingPeriod === 'string' ? winner.record.billingPeriod : null,
    productId: winner && typeof winner.record.providerProductId === 'string' ? winner.record.providerProductId : null,
    endsAt: winner ? winner.verdict.endsAt : null,
    cancellationScheduled: winner ? winner.verdict.cancellationScheduled : false,
    trial: winner ? winner.verdict.trial : false,
    trialEndsAt: winner && winner.verdict.trial ? winner.verdict.endsAt : null,
    stale: winner ? winner.verdict.stale : false,
    subscriptions,
    providers,
    ignored,
    evaluatedAt: new Date(nowMs).toISOString()
  };
}