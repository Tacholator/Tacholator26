/**
 * Persistence for provider-verified subscriptions.
 *
 * The RevenueCat webhook and the on-demand refresh both write through here, so
 * both paths apply one set of identity, staleness and duplicate rules. Every
 * value written comes from a RevenueCat read made by the caller; nothing is
 * taken from a client.
 *
 * Concurrency: the entity API offers no compare-and-set, so two writers can both
 * read "no record" and both create one. This module converges instead of
 * pretending otherwise: matching rows are collapsed to the newest verified one
 * before and after a write. A lost race therefore leaves a duplicate for a
 * moment, never two competing entitlements and never fabricated access.
 */

import { buildSubscriptionRecord, shouldApplyEvent } from './revenueCat.ts';

export interface SyncMeta {
  verifiedAt: string;
  eventId: string | null;
  eventAtMs: number | null;
}

function timeOf(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** The newest authoritative row among duplicates of one provider subscription. */
export function selectNewestRecord(records: any[]): any | null {
  const list = Array.isArray(records) ? records.filter(Boolean) : [];
  if (list.length === 0) return null;

  return list
    .slice()
    .sort((left, right) => {
      const eventDiff = timeOf(left.providerEventAt) - timeOf(right.providerEventAt);
      if (eventDiff !== 0) return eventDiff;
      const verifiedDiff = timeOf(left.lastVerifiedAt) - timeOf(right.lastVerifiedAt);
      if (verifiedDiff !== 0) return verifiedDiff;
      return timeOf(left.updated_date) - timeOf(right.updated_date);
    })
    .pop();
}

async function collapseDuplicates(base44: any, records: any[], keepId: string): Promise<number> {
  let removed = 0;

  for (const record of records) {
    if (!record?.id || record.id === keepId) continue;
    try {
      await base44.asServiceRole.entities.UserSubscription.delete(record.id);
      removed += 1;
    } catch {
      // Already removed by the writer that collapsed the same pair.
    }
  }

  return removed;
}

/**
 * Writes verified provider state for one user.
 *
 * A stored row is identified by (user, provider, provider subscription,
 * environment), so sandbox state can never overwrite production state. A write
 * is skipped when it duplicates the stored event or is older than what is
 * already stored.
 */
export async function syncVerifiedSubscriptions(
  base44: any,
  { userId, subscriptions, meta }: { userId: string; subscriptions: any[]; meta: SyncMeta }
): Promise<{ written: number; skipped: number; collapsed: number; reasons: string[] }> {
  const result = { written: 0, skipped: 0, collapsed: 0, reasons: [] as string[] };
  const list = Array.isArray(subscriptions) ? subscriptions : [];

  for (const subscription of list) {
    const identity = {
      userId,
      provider: subscription.provider,
      providerSubscriptionId: subscription.providerSubscriptionId,
      environment: subscription.environment
    };

    const matches = await base44.asServiceRole.entities.UserSubscription.filter(identity);
    const rows = Array.isArray(matches) ? matches : [];
    const current = selectNewestRecord(rows);

    // Two writers can create the same subscription at once: keep the newest and
    // remove the rest before deciding whether this write may proceed.
    if (rows.length > 1 && current) {
      result.collapsed += await collapseDuplicates(base44, rows, current.id);
    }

    const decision = shouldApplyEvent(
      { eventAtMs: meta.eventAtMs, eventId: meta.eventId, verifiedAt: meta.verifiedAt },
      current
    );

    if (!decision.apply) {
      result.skipped += 1;
      result.reasons.push(decision.reason);
      continue;
    }

    const record = buildSubscriptionRecord(userId, subscription, meta);

    if (current) {
      await base44.asServiceRole.entities.UserSubscription.update(current.id, record);
    } else {
      await base44.asServiceRole.entities.UserSubscription.create(record);
    }
    result.written += 1;

    // Re-read only when the write created a row: a concurrent writer may have
    // created the same one, and the pair has to converge to a single row.
    if (!current) {
      const after = await base44.asServiceRole.entities.UserSubscription.filter(identity);
      const created = Array.isArray(after) ? after : [];
      if (created.length > 1) {
        const winner = selectNewestRecord(created);
        if (winner) result.collapsed += await collapseDuplicates(base44, created, winner.id);
      }
    }
  }

  return result;
}