import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import {
  isBlockingLocalStatus,
  resolveCancellationAction,
  subscriptionBelongsToUser,
  buildCancellationIdempotencyKey,
  classifyStripeError
} from '../../shared/instructorSubscription.ts';
import { buildStripeProviderFields, buildSubscriptionState } from '../../shared/subscriptionSync.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

/** Writes only what the provider has confirmed. */
async function syncLocalState(base44, record, subscription) {
  const state = buildSubscriptionState(subscription);
  const data = {
    cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    currentPeriodStartAt: state.periodStart || record.currentPeriodStartAt || null,
    currentPeriodEndAt: state.periodEnd || record.currentPeriodEndAt || null,
    ...buildStripeProviderFields(subscription, { verifiedAt: new Date().toISOString() })
  };

  if (state.status) data.status = state.status;
  if (state.status === 'cancelled') {
    data.cancelledAt = state.cancelledAt || state.endedAt || new Date().toISOString();
  }

  await base44.asServiceRole.entities.UserSubscription.update(record.id, data);
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can manage an Instructor Pro subscription.' }, { status: 403 });
    }

    const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId: user.id });
    const tracked = records.filter((r) => r.stripeSubscriptionId);
    const record = tracked.find((r) => isBlockingLocalStatus(r.status)) || tracked[0];

    if (!record) return Response.json({ error: 'No active subscription found.' }, { status: 404 });

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });
    const subscription = await stripe.subscriptions.retrieve(record.stripeSubscriptionId).catch((error) => {
      if (error?.code === 'resource_missing') return null;
      throw error;
    });

    if (!subscription) {
      return Response.json({ error: 'This subscription is no longer active.' }, { status: 404 });
    }

    if (!subscriptionBelongsToUser({ subscription, userId: user.id, customerId: record.stripeCustomerId })) {
      return Response.json({ error: 'This subscription does not belong to your account.' }, { status: 403 });
    }

    const decision = resolveCancellationAction(subscription);

    if (decision.action === 'already_cancelled') {
      await syncLocalState(base44, record, subscription);
      return Response.json({
        success: true,
        alreadyCancelled: true,
        message: 'This subscription is already cancelled.'
      });
    }

    if (decision.action === 'already_scheduled') {
      await syncLocalState(base44, record, subscription);
      return Response.json({
        success: true,
        alreadyScheduled: true,
        message: 'Your subscription is already set to cancel at the end of the billing period.'
      });
    }

    if (decision.action === 'cancel_now') {
      const cancelled = await stripe.subscriptions.cancel(subscription.id, {}, {
        idempotencyKey: buildCancellationIdempotencyKey(subscription.id, true)
      });
      await syncLocalState(base44, record, cancelled);
      return Response.json({
        success: true,
        cancelledImmediately: true,
        message: decision.reason === 'trial'
          ? 'Trial cancelled. You will not be charged.'
          : 'Subscription cancelled.'
      });
    }

    // Paid subscription: keep access until the end of the current period.
    const updated = await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: true }, {
      idempotencyKey: buildCancellationIdempotencyKey(subscription.id, false)
    });
    await syncLocalState(base44, record, updated);

    return Response.json({
      success: true,
      cancelAtPeriodEnd: true,
      message: 'Subscription will cancel at end of billing period.'
    });
  } catch (error) {
    const failure = classifyStripeError(error);
    console.error('cancelInstructorSubscription error:', error?.message);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}