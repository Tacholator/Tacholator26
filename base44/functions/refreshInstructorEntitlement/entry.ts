import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { verifyUserSubscriptions, RC_PROJECT_ID } from '../../shared/revenueCat.ts';
import { syncVerifiedSubscriptions } from '../../shared/subscriptionPersistence.ts';
import { resolveEntitlement } from '../../shared/entitlement.ts';

/**
 * Authoritative, on-demand verification of the caller's own RevenueCat
 * subscription.
 *
 * A store result reported by a device proves nothing, so this reads the
 * subscription from RevenueCat with the server secret, writes only what that
 * read returned, and answers with the entitlement resolved from stored records.
 * The webhook and this function therefore converge on the same state.
 *
 * Identity comes from the session alone: no user id, status, expiry, product or
 * verdict is read from the request body. Production only, so a sandbox
 * subscription can never produce access.
 */

const VERIFICATION_TIMEOUT_MS = 15000;
const BURST_GUARD_MS = 5000;
const FRESH_ACCESS_MS = 60000;
const MAX_GUARD_ENTRIES = 500;

/**
 * Best-effort burst guard: one worker instance remembers recent attempts, which
 * dampens a client that calls in a loop. It is deliberately not a distributed
 * rate limit, so the durable "already verified" check above is what keeps a
 * subscriber's repeated presses free.
 */
const recentAttempts = new Map<string, number>();

function newestVerifiedAtMs(records: any[]): number {
  let newest = 0;
  for (const record of Array.isArray(records) ? records : []) {
    const ms = typeof record?.lastVerifiedAt === 'string' ? Date.parse(record.lastVerifiedAt) : NaN;
    if (Number.isFinite(ms) && ms > newest) newest = ms;
  }
  return newest;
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

    const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId });
    const stored = resolveEntitlement({ userId, records, now: startedAt, environment: 'production' });

    // Access already verified moments ago is returned without another read.
    if (stored.state === 'valid' && newestVerifiedAtMs(records) >= startedAt.getTime() - FRESH_ACCESS_MS) {
      return Response.json({
        ...stored,
        refresh: { status: 'fresh', written: 0, skipped: 0, collapsed: 0, retryAfterSeconds: 0 }
      });
    }

    const guard = allowAttempt(userId, startedAt.getTime());
    if (!guard.ok) {
      return Response.json({
        ...stored,
        refresh: {
          status: 'cooldown',
          written: 0,
          skipped: 0,
          collapsed: 0,
          retryAfterSeconds: guard.retryAfterSeconds
        }
      });
    }

    const apiKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');
    if (!apiKey) {
      return Response.json({
        ...stored,
        refresh: { status: 'unavailable', reason: 'revenuecat_api_key_missing', written: 0, skipped: 0, collapsed: 0 }
      });
    }

    const verified = await verifyUserSubscriptions({
      apiKey,
      userId,
      environment: 'production',
      projectId: RC_PROJECT_ID,
      timeoutMs: VERIFICATION_TIMEOUT_MS
    });

    if (!verified.ok) {
      // Provider failure writes nothing: the stored verdict stands, still capped
      // by the expiry the provider last verified.
      return Response.json({
        ...stored,
        refresh: {
          status: 'unavailable',
          reason: verified.error ?? 'revenuecat_verification_failed',
          written: 0,
          skipped: 0,
          collapsed: 0
        }
      });
    }

    // A 404 proves RevenueCat holds no customer for this account: nothing to sync.
    const sync = verified.status === 404
      ? { written: 0, skipped: 0, collapsed: 0, reasons: [] as string[] }
      : await syncVerifiedSubscriptions(base44, {
          userId,
          subscriptions: verified.subscriptions,
          // Stamped when the read began, so a concurrent webhook that verified
          // later keeps the newer write.
          meta: { verifiedAt: startedAt.toISOString(), eventId: null, eventAtMs: null }
        });

    const updated = await base44.asServiceRole.entities.UserSubscription.filter({ userId });
    const entitlement = resolveEntitlement({
      userId,
      records: updated,
      now: new Date(),
      environment: 'production'
    });

    return Response.json({
      ...entitlement,
      refresh: {
        status: 'verified',
        written: sync.written,
        skipped: sync.skipped,
        collapsed: sync.collapsed,
        reasons: sync.reasons,
        customerAbsent: verified.status === 404
      }
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}