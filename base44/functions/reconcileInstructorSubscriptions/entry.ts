import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import { isInternalCall } from '../../shared/internalAuth.ts';
import { isBlockingStripeStatus } from '../../shared/instructorSubscription.ts';
import {
  buildStripeProviderFields,
  buildSubscriptionState,
  resolveProItem
} from '../../shared/subscriptionSync.ts';

/**
 * Instructor Pro subscription reconciliation.
 *
 * Reads authoritative Stripe state for each instructor, compares it with the
 * local records and repairs stale fields. It is deliberately conservative:
 *  - dry run by default, so nothing is written unless dryRun is explicitly false;
 *  - it never cancels, pauses or creates a Stripe subscription;
 *  - it never deletes a local record, and never invents a subscription row;
 *  - duplicate billable subscriptions are reported, not resolved.
 *
 * Invocation is restricted to the platform owner or an internal server caller
 * holding the shared internal token, because it reads every instructor's
 * billing state.
 */

const STRIPE_API_VERSION = '2024-11-20.acacia';

/** Platform owner, matching the guard used by the admin views. */
const OWNER_EMAIL = 'fasobah@gmail.com';

const MAX_USERS = 25;
const MAX_SUBSCRIPTIONS = 100;
const MAX_REPORT_ITEMS = 100;

/** A verification older than this is reported as stale. */
const FRESHNESS_MS = 48 * 60 * 60 * 1000;

function parseIsoMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function subscriptionIdOf(record) {
  const candidates = [record?.providerSubscriptionId, record?.stripeSubscriptionId];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

/** Changes between verified provider state and the stored record. */
function diffRecord(record, subscription, nowIso) {
  const fields = buildStripeProviderFields(subscription, {
    verifiedAt: nowIso,
    eventAt: null,
    eventId: null,
    environment: null
  });
  const state = buildSubscriptionState(subscription);
  const changes: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(fields)) {
    if (record[key] !== value) changes[key] = value;
  }

  if (state.status && state.status !== record.status) changes.status = state.status;
  if (state.periodStart && state.periodStart !== record.currentPeriodStartAt) {
    changes.currentPeriodStartAt = state.periodStart;
  }
  if (state.periodEnd && state.periodEnd !== record.currentPeriodEndAt) {
    changes.currentPeriodEndAt = state.periodEnd;
  }
  if (state.trialEnd && state.trialEnd !== record.trialEndAt) changes.trialEndAt = state.trialEnd;
  if (state.cancelAtPeriodEnd !== (record.cancelAtPeriodEnd === true)) {
    changes.cancelAtPeriodEnd = state.cancelAtPeriodEnd;
  }
  if (state.customerId && state.customerId !== record.stripeCustomerId) {
    changes.stripeCustomerId = state.customerId;
  }
  if (record.stripeSubscriptionId !== subscription.id) {
    changes.stripeSubscriptionId = subscription.id;
  }

  return changes;
}

async function reconcileUser({ stripe, base44, userId, records, nowIso, dryRun, report }) {
  const tracked = records.filter((record) => record.stripeCustomerId || subscriptionIdOf(record));
  if (tracked.length === 0) {
    report.usersWithoutProviderLinks.push({ userId, records: records.length });
    return;
  }

  const customerIds = [...new Set(tracked.map((record) => record.stripeCustomerId).filter(Boolean))];
  const localBySubscription = new Map();
  for (const record of tracked) {
    const id = subscriptionIdOf(record);
    if (id && !localBySubscription.has(id)) localBySubscription.set(id, record);
  }

  // 1. Authoritative provider state, verified against ownership first.
  const providerSubscriptions = new Map();

  for (const customerId of customerIds) {
    const customer = await stripe.customers.retrieve(customerId).catch((error) => {
      if (error?.code === 'resource_missing') return null;
      throw error;
    });

    if (!customer || customer.deleted) {
      report.orphaned.push({ userId, customerId, reason: 'customer_missing_at_provider' });
      continue;
    }
    if (customer.metadata?.userId !== userId) {
      report.ownershipMismatches.push({ userId, customerId, reason: 'customer_owned_by_another_user' });
      continue;
    }

    const listed = await stripe.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: MAX_SUBSCRIPTIONS
    });

    for (const subscription of listed.data) {
      if (subscription.metadata?.userId && subscription.metadata.userId !== userId) {
        report.ownershipMismatches.push({
          userId,
          customerId,
          subscriptionId: subscription.id,
          reason: 'subscription_owned_by_another_user'
        });
        continue;
      }
      // Only Instructor Pro subscriptions are ours to reconcile here.
      if (!resolveProItem(subscription)) continue;
      providerSubscriptions.set(subscription.id, subscription);
    }
  }

  // 2. Locally tracked subscriptions the customer listing did not return.
  for (const subscriptionId of localBySubscription.keys()) {
    if (providerSubscriptions.has(subscriptionId)) continue;
    const subscription = await stripe.subscriptions.retrieve(subscriptionId).catch((error) => {
      if (error?.code === 'resource_missing') return null;
      throw error;
    });
    if (!subscription) {
      report.orphaned.push({ userId, subscriptionId, reason: 'subscription_missing_at_provider' });
      continue;
    }
    if (subscription.metadata?.userId && subscription.metadata.userId !== userId) {
      report.ownershipMismatches.push({
        userId,
        subscriptionId,
        reason: 'subscription_owned_by_another_user'
      });
      continue;
    }
    if (!resolveProItem(subscription)) continue;
    providerSubscriptions.set(subscription.id, subscription);
  }

  // 3. Field-level repair, provider state always winning.
  for (const [subscriptionId, subscription] of providerSubscriptions) {
    const record = localBySubscription.get(subscriptionId) || null;
    if (!record) {
      report.missingLocalRecords.push({
        userId,
        subscriptionId,
        status: subscription.status,
        reason: 'provider_subscription_without_local_record'
      });
      continue;
    }

    const changes = diffRecord(record, subscription, nowIso);
    const fields = Object.keys(changes);
    if (fields.length === 0) {
      report.matched += 1;
      continue;
    }

    report.changes.push({ userId, recordId: record.id, subscriptionId, fields });

    if (dryRun) {
      report.plannedUpdates += 1;
    } else {
      await base44.asServiceRole.entities.UserSubscription.update(record.id, changes);
      report.updated += 1;
    }
  }

  // 4. More than one billable Pro subscription is reported, never cancelled.
  const billable = [...providerSubscriptions.values()].filter((subscription) =>
    isBlockingStripeStatus(subscription.status)
  );
  if (billable.length > 1) {
    report.duplicateBillableSubscriptions.push({
      userId,
      subscriptions: billable.map((subscription) => ({
        subscriptionId: subscription.id,
        status: subscription.status,
        currentPeriodEndAt: buildSubscriptionState(subscription).periodEnd
      })),
      action: 'reported_only'
    });
  }
}

export default async function (req) {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  const base44 = createClientFromRequest(req);
  const payload = await req.json().catch(() => ({}));

  // Only the platform owner, or an internal server caller, may reconcile.
  if (!isInternalCall(req, payload)) {
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin' || user.email !== OWNER_EMAIL) {
      return Response.json({ error: 'Reconciliation is restricted to the platform owner.' }, { status: 403 });
    }
  }

  const dryRun = payload.dryRun !== false;
  const scopeUserId = typeof payload.userId === 'string' && payload.userId ? payload.userId : null;
  const requestedLimit = Number(payload.limit);
  const userLimit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), MAX_USERS)
    : MAX_USERS;

  const nowIso = new Date().toISOString();
  const report = {
    dryRun,
    generatedAt: nowIso,
    scannedUsers: 0,
    scannedRecords: 0,
    matched: 0,
    plannedUpdates: 0,
    updated: 0,
    changes: [],
    duplicateBillableSubscriptions: [],
    orphaned: [],
    ownershipMismatches: [],
    missingLocalRecords: [],
    staleRecords: [],
    usersWithoutProviderLinks: [],
    errors: []
  };

  const listed = await base44.asServiceRole.entities.UserSubscription.list('-updated_date', 500);
  const records = Array.isArray(listed) ? listed : (listed?.items || []);
  report.scannedRecords = records.length;

  const byUser = new Map();
  for (const record of records) {
    if (!record?.userId) continue;
    if (scopeUserId && record.userId !== scopeUserId) continue;
    if (!byUser.has(record.userId)) byUser.set(record.userId, []);
    byUser.get(record.userId).push(record);
  }

  // Stale verification is reported for every scanned record, including those
  // whose user is not reached by the per-user limit below.
  for (const record of records) {
    if (scopeUserId && record.userId !== scopeUserId) continue;
    const verifiedAt = parseIsoMs(record.lastVerifiedAt);
    if (verifiedAt === null) {
      report.staleRecords.push({ userId: record.userId, recordId: record.id, reason: 'never_verified' });
    } else if (Date.now() - verifiedAt > FRESHNESS_MS) {
      report.staleRecords.push({
        userId: record.userId,
        recordId: record.id,
        lastVerifiedAt: record.lastVerifiedAt,
        reason: 'verification_expired'
      });
    }
  }

  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });

  for (const userId of [...byUser.keys()].slice(0, userLimit)) {
    report.scannedUsers += 1;
    try {
      await reconcileUser({
        stripe,
        base44,
        userId,
        records: byUser.get(userId),
        nowIso,
        dryRun,
        report
      });
    } catch (error) {
      // One unreachable customer or a provider outage must not abort the run:
      // the failure is reported and the remaining accounts are still checked.
      report.errors.push({ userId, message: error?.message || 'reconciliation failed' });
    }
  }

  const summary = {
    users: report.scannedUsers,
    records: report.scannedRecords,
    matched: report.matched,
    pendingChanges: report.changes.length,
    written: report.updated,
    duplicateAccounts: report.duplicateBillableSubscriptions.length,
    orphanedRecords: report.orphaned.length,
    ownershipMismatches: report.ownershipMismatches.length,
    missingLocalRecords: report.missingLocalRecords.length,
    staleRecords: report.staleRecords.length,
    errors: report.errors.length
  };

  return Response.json({
    ...report,
    summary,
    changes: report.changes.slice(0, MAX_REPORT_ITEMS),
    staleRecords: report.staleRecords.slice(0, MAX_REPORT_ITEMS),
    note: dryRun ? 'Dry run: nothing was written.' : 'Changes were written.'
  });
}