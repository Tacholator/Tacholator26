/**
 * Persistence for provider-verified subscriptions.
 *
 * The RevenueCat webhook and the on-demand refresh both write through here, so
 * both paths apply one set of identity, ordering and duplicate rules. Every value
 * written comes from a RevenueCat read made by the caller; nothing is taken from
 * a client.
 *
 * Nothing here deletes a record. When more than one row exists for one provider
 * subscription the write is refused and the conflict is reported, so a human
 * decides which row is authoritative instead of this module guessing. Previously
 * verified access is still served by the entitlement resolver, which collapses
 * duplicate representations for display without touching the records.
 *
 * Concurrency: Base44 has no transaction, but `updateMany` filtered on the record
 * id and its own `updated_date` is a conditional write that reports how many rows
 * it changed. A write is applied only to the exact row version that was read; if
 * the row moved on in between, the update changes nothing and this module reports
 * it rather than overwriting newer state.
 */

import { buildSubscriptionRecord, shouldApplyEvent } from './revenueCat.ts';

export interface SyncMeta {
  verifiedAt: string;
  eventId: string | null;
  eventAtMs: number | null;
}

export interface SyncConflict {
  provider: string | null;
  providerSubscriptionId: string | null;
  environment: string | null;
  records: number;
}

export interface SyncResult {
  written: number;
  skipped: number;
  conflicts: SyncConflict[];
  reasons: string[];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The provider subscription a stored row describes, or null when unidentified. */
export function identityKey(record: any): string | null {
  const provider = textOf(record?.provider);
  const providerSubscriptionId = textOf(record?.providerSubscriptionId);
  if (!provider || !providerSubscriptionId) return null;
  return `${provider}|${textOf(record?.environment)}|${providerSubscriptionId}`;
}

/**
 * Provider subscriptions this account holds more than one stored row for.
 * Ownership is uncertain for each of them, so no new purchase may rely on it.
 */
export function findIdentityConflicts(records: any[]): SyncConflict[] {
  const groups = new Map<string, any[]>();

  for (const record of Array.isArray(records) ? records : []) {
    const key = identityKey(record);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(record);
    groups.set(key, list);
  }

  const conflicts: SyncConflict[] = [];

  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const [first] = list;
    conflicts.push({
      provider: first.provider ?? null,
      providerSubscriptionId: first.providerSubscriptionId ?? null,
      environment: first.environment ?? null,
      records: list.length
    });
  }

  return conflicts;
}

/**
 * Writes verified provider state for one user.
 *
 * A stored row is identified by (user, provider, provider subscription,
 * environment), so sandbox state can never overwrite production state. A write is
 * skipped when it duplicates the stored event, is older than what is already
 * stored, or when the stored rows for that subscription disagree.
 */
export async function syncVerifiedSubscriptions(
  base44: any,
  { userId, subscriptions, meta }: { userId: string; subscriptions: any[]; meta: SyncMeta }
): Promise<SyncResult> {
  const result: SyncResult = { written: 0, skipped: 0, conflicts: [], reasons: [] };
  const list = Array.isArray(subscriptions) ? subscriptions : [];
  const entity = () => base44.asServiceRole.entities.UserSubscription;

  for (const subscription of list) {
    const identity = {
      userId,
      provider: subscription.provider,
      providerSubscriptionId: subscription.providerSubscriptionId,
      environment: subscription.environment
    };

    const matches = await entity().filter(identity);
    const rows = Array.isArray(matches) ? matches : [];

    // Duplicates are preserved and reported: choosing one to overwrite would
    // decide ownership from whichever row happened to sort first.
    if (rows.length > 1) {
      result.conflicts.push({
        provider: subscription.provider ?? null,
        providerSubscriptionId: subscription.providerSubscriptionId ?? null,
        environment: subscription.environment ?? null,
        records: rows.length
      });
      result.reasons.push('conflicting_duplicate_records');
      continue;
    }

    const current = rows[0] ?? null;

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

    // A refresh carries no provider event, so the stored event markers and the
    // consumed-trial marker are carried forward rather than cleared.
    if (current) {
      if (!record.providerEventId && current.providerEventId) record.providerEventId = current.providerEventId;
      if (!record.providerEventAt && current.providerEventAt) record.providerEventAt = current.providerEventAt;
      if (!record.trialConsumedAt && current.trialConsumedAt) record.trialConsumedAt = current.trialConsumedAt;
    }

    if (!current) {
      await entity().create(record);
      result.written += 1;

      // A concurrent writer may have created the same subscription at the same
      // moment. Report that pair; never remove either record.
      const after = await entity().filter(identity);
      const created = Array.isArray(after) ? after : [];

      if (created.length > 1) {
        result.conflicts.push({
          provider: subscription.provider ?? null,
          providerSubscriptionId: subscription.providerSubscriptionId ?? null,
          environment: subscription.environment ?? null,
          records: created.length
        });
        result.reasons.push('concurrent_create_conflict');
      }

      continue;
    }

    if (!current.updated_date) {
      result.skipped += 1;
      result.reasons.push('missing_record_version');
      continue;
    }

    const applied = await entity().updateMany(
      { id: current.id, updated_date: current.updated_date },
      { $set: record }
    );

    if (!applied || applied.updated !== 1) {
      // The row changed between the read and this write, so this decision is
      // based on state that no longer exists. Drop it rather than apply it.
      result.skipped += 1;
      result.reasons.push('concurrent_write');
      continue;
    }

    result.written += 1;
  }

  return result;
}