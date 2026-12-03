import { createClientFromRequest } from 'npm:@base44/sdk@0.8.64';
import { readAuthoritativeSubscriptions, RC_PROJECT_ID } from '../../shared/revenueCat.ts';
import { syncVerifiedSubscriptions } from '../../shared/subscriptionPersistence.ts';
import { resolveEntitlement } from '../../shared/entitlement.ts';

/**
 * Authoritative, on-demand verification of the caller's own RevenueCat
 * subscription.
 *
 * A store result reported by a device proves nothing, so this reads the
 * subscription from RevenueCat with the server secret, writes only what that
 * complete read returned, and answers with the entitlement resolved from stored
 * records. The webhook and this function therefore converge on the same state.
 *
 * Identity comes from the session alone: no user id, status, expiry, product or
 * verdict is read from the request body. Production only, so a sandbox
 * subscription can never produce access.
 */

const VERIFICATION_TIMEOUT_MS = 15000;
const BURST_GUARD_MS = 5000;
const FRESH_ACCESS_MS = 60000;
const MAX_GUARD_ENTRIES = 500;
const RC_PROVIDERS = ['apple', 'google'];

/**
 * Best-effort burst guard: one worker instance remembers recent attempts, which
 * dampens a client that calls in a loop. It is deliberately not a distributed
 * rate limit, and another worker instance does not see it, so the durable
 * "already verified" check above is what keeps a subscriber's presses free.
 */
const recentAttempts = new Map<string, number>();

/** Safe, non-diagnostic reasons a caller may see. Internals stay in the logs. */
function publicReason(internal: string): string {
  const code = String(internal || '').split(':')[0];

  if (code === 'revenuecat_timeout' || code === 'verification_deadline_exceeded') return 'provider_timeout';
  if (code === 'revenuecat_unreachable') return 'provider_unreachable';
  if (code === 'api_key_missing' || code === 'revenuecat_api_key_missing') return 'not_configured';
  if (
    code.startsWith('revenuecat_auth') ||
    code === 'revenuecat_project_mismatch' ||
    code === 'revenuecat_configuration_unverified'
  ) {
    return 'configuration_error';
  }

  return 'provider_unavailable';
}

/**
 * When the subscription that actually grants access was last verified.
 *
 * Only the granting RevenueCat record counts. An unrelated Stripe row, a sandbox
 * row, or a different subscription must never make this account look freshly
 * checked and suppress the verification.
 */
function grantingVerifiedAtMs(records: any[], entitlement: any): number {
  const granting = (entitlement?.subscriptions ?? []).filter(
    (summary: any) =>
      summary?.grantsAccess &&
      summary?.verified &&
      RC_PROVIDERS.includes(summary?.provider) &&
      summary?.environment === 'production'
  );

  const ids = new Set(granting.map((summary: any) => summary.recordId).filter(Boolean));
  let newest = 0;

  for (const record of Array.isArray(records) ? records : []) {
    if (!ids.has(record?.id)) continue;
    const ms = Date.parse(record?.lastVerifiedAt);
    if (Number.isFinite(ms) && ms > newest) newest = ms;
  }

  return newest;
}

/** Stored RevenueCat production rows, for absence and uncertainty reporting. */
function storedRevenueCatRecords(records: any[]): any[] {
  return (Array.isArray(records) ? records : []).filter(
    (record) =>
      RC_PROVIDERS.includes(record?.provider) &&
      record?.environment === 'production' &&
      typeof record?.providerSubscriptionId === 'string'
  );
}

function allowAttempt(userId: string, nowMs: number): { ok: boolean; retryAfterSeconds: number } {
  const previous = recentAttempts.get(userId);

  if (typeof previous === 'number' && nowMs - previous < BURST_GUARD_MS) {
    const remaining = BURST_GUARD_MS - (nowMs - previous);
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(remaining / 1000)) };
  }

  if (recentAttempts.size >= MAX_GUARD_ENTRIES) {
    for (const [key, at] of recentAttempts) {
      if (nowMs - at >= BURST_GUARD_MS) recentAttempts.delete(key);
    }
  }

  recentAttempts.set(userId, nowMs);
  return { ok: true, retryAfterSeconds: 0 };
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Instructors are the only accounts that can hold Instructor Pro.
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can refresh their subscription.' }, { status: 403 });
    }

    const userId = user.id;
    const startedAt = new Date();
    const entity = () => base44.asServiceRole.entities.UserSubscription;

    const records = await entity().filter({ userId });

    // Re-resolved immediately before every response, so a slow provider request
    // can never return access that has since expired.
    const entitlementNow = (list: any[]) =>
      resolveEntitlement({ userId, records: list, now: new Date(), environment: 'production' });

    const stored = entitlementNow(records);

    // Access already verified moments ago is returned without another read.
    if (
      stored.state === 'valid' &&
      grantingVerifiedAtMs(records, stored) >= startedAt.getTime() - FRESH_ACCESS_MS
    ) {
      return Response.json({
        ...entitlementNow(records),
        refresh: { status: 'fresh', written: 0, skipped: 0, conflicts: 0, unconfirmed: 0, retryAfterSeconds: 0 }
      });
    }

    const guard = allowAttempt(userId, startedAt.getTime());
    if (!guard.ok) {
      return Response.json({
        ...entitlementNow(records),
        refresh: {
          status: 'cooldown',
          written: 0,
          skipped: 0,
          conflicts: 0,
          unconfirmed: 0,
          retryAfterSeconds: guard.retryAfterSeconds
        }
      });
    }

    const apiKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');
    if (!apiKey) {
      return Response.json({
        ...entitlementNow(records),
        refresh: { status: 'unavailable', reason: 'not_configured', written: 0, skipped: 0, conflicts: 0, unconfirmed: 0 }
      });
    }

    // The same complete-response read the webhook and purchase eligibility use:
    // portable transport, 200 with nothing rejected, and absence proven before it
    // counts.
    const read = await readAuthoritativeSubscriptions({
      apiKey,
      userId,
      environment: 'production',
      projectId: RC_PROJECT_ID,
      timeoutMs: VERIFICATION_TIMEOUT_MS
    });

    if (read.kind === 'unavailable') {
      // Provider failure writes nothing: the stored verdict stands, still capped
      // by the expiry the provider last verified.
      console.warn('refreshInstructorEntitlement verification unavailable:', read.reason);
      return Response.json({
        ...entitlementNow(records),
        refresh: {
          status: 'unavailable',
          reason: publicReason(read.reason),
          written: 0,
          skipped: 0,
          conflicts: 0,
          unconfirmed: 0
        }
      });
    }

    if (read.kind === 'absent') {
      // RevenueCat holds no customer for this account, yet stored rows may exist.
      // Absence is not a cancellation, so nothing is revoked, deleted or invented:
      // the uncertainty is reported instead.
      const unconfirmed = storedRevenueCatRecords(records).length;

      return Response.json({
        ...entitlementNow(records),
        refresh: { status: 'absent', written: 0, skipped: 0, conflicts: 0, unconfirmed }
      });
    }

    const sync = await syncVerifiedSubscriptions(base44, {
      userId,
      subscriptions: read.result.subscriptions,
      // Stamped when the read began, so a concurrent webhook that verified later
      // keeps the newer write.
      meta: { verifiedAt: startedAt.toISOString(), eventId: null, eventAtMs: null }
    });

    const updated = await entity().filter({ userId });

    // Stored RevenueCat subscriptions this complete response did not mention.
    // They are left exactly as they are and reported, never treated as cancelled.
    const verifiedKeys = new Set(
      read.result.subscriptions.map(
        (subscription: any) => `${subscription.provider}|${subscription.environment}|${subscription.providerSubscriptionId}`
      )
    );
    const unconfirmed = storedRevenueCatRecords(updated).filter(
      (record) => !verifiedKeys.has(`${record.provider}|${record.environment}|${record.providerSubscriptionId}`)
    ).length;

    // A conflict, a write that lost a race, or a stored subscription missing from
    // a complete response all mean synchronisation did not fully settle, so this
    // does not claim the account was verified.
    const unsettled =
      sync.conflicts.length > 0 ||
      sync.reasons.includes('concurrent_write') ||
      sync.reasons.includes('missing_record_version');

    const status = unsettled ? 'conflicted' : unconfirmed > 0 ? 'partial' : 'verified';

    return Response.json({
      ...entitlementNow(updated),
      refresh: {
        status,
        written: sync.written,
        skipped: sync.skipped,
        conflicts: sync.conflicts.length,
        unconfirmed
      }
    });
  } catch (error) {
    // Nothing internal reaches the caller.
    console.error('refreshInstructorEntitlement failed:', error);
    return Response.json({ error: 'refresh_failed' }, { status: 500 });
  }
}