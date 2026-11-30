import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import {
  isBlockingLocalStatus,
  isUpgradeEligible,
  latestInvoiceIdOf,
  resolveUpgradeSettlement,
  subscriptionBelongsToUser,
  billingPeriodForSubscription,
  buildUpgradeIdempotencyKey,
  classifyStripeError
} from '../../shared/instructorSubscription.ts';
import { buildStripeProviderFields, buildSubscriptionState } from '../../shared/subscriptionSync.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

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

    if (!record) return Response.json({ error: 'No active subscription found.' }, { status: 400 });

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });
    const subscription = await stripe.subscriptions.retrieve(record.stripeSubscriptionId).catch((error) => {
      if (error?.code === 'resource_missing') return null;
      throw error;
    });

    if (!subscription) {
      return Response.json({ error: 'No active subscription found.' }, { status: 404 });
    }

    if (!subscriptionBelongsToUser({ subscription, userId: user.id, customerId: record.stripeCustomerId })) {
      return Response.json({ error: 'This subscription does not belong to your account.' }, { status: 403 });
    }

    const eligibility = isUpgradeEligible(subscription);
    if (!eligibility.ok) {
      return Response.json({ error: eligibility.message, code: eligibility.reason }, { status: 400 });
    }

    // Unchanged billing policy: switch price, prorate the change, start the new cycle now.
    let updated;
    try {
      updated = await stripe.subscriptions.update(subscription.id, {
        items: [{ id: eligibility.itemId, price: eligibility.targetPriceId }],
        proration_behavior: 'create_prorations',
        billing_cycle_anchor: 'now'
      }, {
        idempotencyKey: buildUpgradeIdempotencyKey(
          subscription.id,
          eligibility.targetPriceId,
          subscription.items?.data?.[0]?.current_period_start
        )
      });
    } catch (error) {
      const failure = classifyStripeError(error);
      console.error('upgradeInstructorSubscription: provider update failed', error?.message);
      return Response.json({
        error: failure.status === 402
          ? 'Your card was declined, so the upgrade did not complete. Please update your payment method and try again.'
          : 'The upgrade could not be completed. Please try again.',
        code: 'upgrade_failed'
      }, { status: failure.status });
    }

    // The proration invoice is the payment evidence. Subscription status alone
    // can stay active while that invoice is still open or uncollectible.
    const invoiceId = latestInvoiceIdOf(updated);
    let invoice = null;
    if (invoiceId) {
      invoice = await stripe.invoices.retrieve(invoiceId).catch((error) => {
        console.error('upgradeInstructorSubscription: invoice lookup failed', error?.message);
        return null;
      });
    }

    const settlement = resolveUpgradeSettlement(updated, invoice);

    // Local state comes from the verified provider response only.
    const state = buildSubscriptionState(updated);
    const data: Record<string, unknown> = {
      cancelAtPeriodEnd: state.cancelAtPeriodEnd,
      currentPeriodStartAt: state.periodStart || record.currentPeriodStartAt || null,
      currentPeriodEndAt: state.periodEnd || record.currentPeriodEndAt || null,
      ...buildStripeProviderFields(updated, { verifiedAt: new Date().toISOString() })
    };

    const period = billingPeriodForSubscription(updated);
    if (period) data.billingPeriod = period;
    if (state.status) data.status = state.status;
    if (state.trialEnd) data.trialEndAt = state.trialEnd;

    await base44.asServiceRole.entities.UserSubscription.update(record.id, data);

    // A proration payment that was not taken leaves the subscription incomplete,
    // past due, or active with an open invoice. That is a real, synced state, but
    // it is not a paid upgrade.
    if (!settlement.settled) {
      return Response.json({
        success: false,
        code: 'upgrade_incomplete',
        reason: settlement.reason,
        error: settlement.reason === 'payment_pending'
          ? 'Your upgrade is waiting for the payment to clear. Your plan will change once it does.'
          : 'Your upgrade did not complete because the payment was not taken. Please check your payment method and try again.'
      }, { status: 402 });
    }

    return Response.json({ success: true, billingPeriod: period || null });
  } catch (error) {
    const failure = classifyStripeError(error);
    console.error('upgradeInstructorSubscription error:', error?.message);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}