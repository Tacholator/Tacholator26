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
 *    supported provider, and was written for the environment being resolved;
 *  - access is decided from the provider status plus a verified end date, never
 *    from the local status alone;
 *  - past due, unpaid, incomplete, revoked, expired and unknown states never
 *    grant access, and neither does a missing or invalid date;
 *  - a scheduled cancellation keeps access until its confirmed termination date;
 *  - every provider is evaluated, so one lapsing provider cannot remove access
 *    another provider still grants.
 */

export type Provider = 'stripe' | 'apple' | 'google';
export type EntitlementState = 'valid' | 'expired' | 'none';
export type Environment = 'production' | 'sandbox';

export interface EntitlementRecord {
  id?: string;
  userId?: string;
  status?: string;
  provider?: string;
  providerStatus?: string;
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
  updated_date?: string;
  updatedAt?: string;
  created_date?: string;
}

export interface RecordVerdict {
  recordId: string | null;
  provider: Provider | null;
  status: string | null;
  environment: Environment | null;
  grantsAccess: boolean;
  endsAt: string | null;
  cancellationScheduled: boolean;
  trial: boolean;
  reason: string;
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
    billing_grace_period: 'grant',
    expired: 'deny',
    revoked: 'deny',
    billing_retry: 'deny'
  },
  google: {
    active: 'grant',
    in_grace_period: 'grant',
    on_hold: 'deny',
    paused: 'deny',
    expired: 'deny',
    pending: 'deny',
    pending_purchase_canceled: 'deny',
    canceled: 'deny'
  }
};

/** Statuses whose end date is the trial end rather than a paid period end. */
const TRIAL_STATUSES: Record<Provider, string[]> = {
  stripe: ['trialing'],
  apple: [],
  google: []
};

/** Statuses whose end date is an explicit provider grace end. */
const GRACE_STATUSES: Record<Provider, string[]> = {
  stripe: [],
  apple: ['billing_grace_period'],
  google: ['in_grace_period']
};

/**
 * Legacy records predate the provider fields, so their local status stands in
 * for the provider status. `grace` is deliberately not mapped to a provider
 * status: a local grace flag is not verified provider state.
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

const IGNORED_REASONS = [
  'invalid_record',
  'user_mismatch',
  'unsupported_provider',
  'unknown_environment',
  'sandbox'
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
  if (typeof value !== 'string' || !value.trim()) return 'production';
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

function recordRank(record: EntitlementRecord) {
  const identity = record.providerSubscriptionId || record.providerStatus ? 1 : 0;
  const verified = firstTime([record.providerEventAt, record.lastVerifiedAt]);
  const touched = firstTime([record.updated_date, record.updatedAt, record.created_date]);
  return { identity, verified, touched, id: String(record.id || '') };
}

/** Positive when `a` is the more authoritative of two records for one provider. */
function compareRank(a: EntitlementRecord, b: EntitlementRecord): number {
  const left = recordRank(a);
  const right = recordRank(b);
  if (left.identity !== right.identity) return left.identity - right.identity;
  if ((left.verified === null) !== (right.verified === null)) return left.verified === null ? -1 : 1;
  if (left.verified !== null && right.verified !== null && left.verified !== right.verified) {
    return left.verified - right.verified;
  }
  if ((left.touched === null) !== (right.touched === null)) return left.touched === null ? -1 : 1;
  if (left.touched !== null && right.touched !== null && left.touched !== right.touched) {
    return left.touched - right.touched;
  }
  if (left.id === right.id) return 0;
  return left.id > right.id ? 1 : -1;
}

export function evaluateRecord(
  record: EntitlementRecord,
  options: { userId?: string | null; now?: Date | number | string; environment?: Environment } = {}
): RecordVerdict {
  const nowMs = parseTime(options.now) ?? Date.now();
  const target = options.environment || 'production';
  const userId = options.userId || null;

  const base: RecordVerdict = {
    recordId: record && record.id ? String(record.id) : null,
    provider: null,
    status: null,
    environment: null,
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

  const environment = normalizeEnvironment(record.environment);
  if (!environment) return { ...base, provider, reason: 'unknown_environment' };
  if (target === 'production' && environment === 'sandbox') {
    return { ...base, provider, environment, reason: 'sandbox' };
  }

  const status = resolveStatus(record);
  if (!status || status === 'none') {
    return { ...base, provider, environment, reason: 'no_plan' };
  }

  const rule = ACCESS_BY_PROVIDER[provider][status];
  if (!rule) {
    return {
      ...base,
      provider,
      environment,
      status,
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
    return { ...base, provider, environment, status, trial, cancellationScheduled, reason: 'missing_dates' };
  }

  const endsAt = toIso(endsAtMs);
  if (rule === 'deny') {
    return {
      ...base,
      provider,
      environment,
      status,
      trial,
      endsAt,
      cancellationScheduled,
      reason: `status_${status}`
    };
  }

  if (endsAtMs <= nowMs) {
    return {
      ...base,
      provider,
      environment,
      status,
      trial,
      endsAt,
      cancellationScheduled,
      reason: trial ? 'trial_ended' : 'period_ended'
    };
  }

  return {
    ...base,
    provider,
    environment,
    status,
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
  environment = 'production'
}: {
  userId?: string | null;
  records?: EntitlementRecord[];
  now?: Date | number | string;
  environment?: Environment;
} = {}): Entitlement {
  const nowMs = parseTime(now) ?? Date.now();
  const list = Array.isArray(records) ? records : [];
  const options = { userId, now: nowMs, environment };

  const entries = list.map((record) => ({
    record,
    verdict: evaluateRecord(record, options)
  }));

  const ignored = entries
    .filter(({ verdict }) => IGNORED_REASONS.includes(verdict.reason))
    .map(({ verdict }) => ({ recordId: verdict.recordId, reason: verdict.reason }));

  // One authoritative record per provider: the newest verified state wins, and
  // a placeholder row without provider identity can never shadow a real one.
  const authoritative = new Map<Provider, { record: EntitlementRecord; verdict: RecordVerdict }>();
  for (const entry of entries) {
    const { verdict } = entry;
    if (!verdict.provider || IGNORED_REASONS.includes(verdict.reason)) continue;
    const current = authoritative.get(verdict.provider);
    if (!current || compareRank(entry.record, current.record) > 0) {
      authoritative.set(verdict.provider, entry);
    }
  }

  const providers: ProviderSummary[] = [...authoritative.values()]
    .map(({ verdict }) => ({
      provider: verdict.provider as Provider,
      grantsAccess: verdict.grantsAccess,
      status: verdict.status,
      endsAt: verdict.endsAt,
      cancellationScheduled: verdict.cancellationScheduled,
      trial: verdict.trial,
      reason: verdict.reason,
      recordId: verdict.recordId
    }))
    .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));

  const granting = [...authoritative.values()].filter(({ verdict }) => verdict.grantsAccess);
  granting.sort((a, b) => {
    const left = parseTime(a.verdict.endsAt) ?? 0;
    const right = parseTime(b.verdict.endsAt) ?? 0;
    if (left !== right) return right - left;
    const aProvider = a.verdict.provider || '';
    const bProvider = b.verdict.provider || '';
    return aProvider < bProvider ? -1 : aProvider > bProvider ? 1 : 0;
  });

  const winner = granting[0] || null;
  const meaningful = providers.filter((provider) => provider.reason !== 'no_plan');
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
    providers,
    ignored,
    evaluatedAt: new Date(nowMs).toISOString()
  };
}