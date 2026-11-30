import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import {
  BILLING_PERIODS,
  TRIAL_DAYS,
  isSupportedBillingPeriod,
  resolveCheckoutEligibility,
  resolveTrialEligibility,
  isUsableCheckoutSession,
  validateProPrice,
  formatPriceLabel,
  buildCheckoutSessionParams,
  buildCheckoutIdempotencyKey,
  buildCustomerIdempotencyKey,
  classifyStripeError
} from '../../shared/instructorSubscription.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

/**
 * Stores the verified customer on the instructor's own record.
 * Only the customer id and billing period are written: status and period dates
 * always come from the webhook, never from a checkout attempt.
 */
async function persistCustomer({ base44, records, user, customerId, billingPeriod }) {
  const record = records.find((r) => r.stripeCustomerId === customerId) || records[0];

  if (record) {
    const changes = {};
    if (record.stripeCustomerId !== customerId) changes.stripeCustomerId = customerId;
    if (record.billingPeriod !== billingPeriod) changes.billingPeriod = billingPeriod;
    if (Object.keys(changes).length > 0) {
      await base44.asServiceRole.entities.UserSubscription.update(record.id, changes);
    }
    return;
  }

  await base44.asServiceRole.entities.UserSubscription.create({
    userId: user.id,
    billingPeriod,
    status: 'none',
    stripeCustomerId: customerId
  });
}

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can manage an Instructor Pro subscription.' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const billingPeriod = body?.billingPeriod;
    if (!isSupportedBillingPeriod(billingPeriod)) {
      return Response.json({ error: 'Invalid billing period. Use "monthly" or "yearly".' }, { status: 400 });
    }

    // Price, customer, subscription and trial are decided here. Nothing the
    // caller sends for those is ever used.
    const priceId = BILLING_PERIODS[billingPeriod];
    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });

    // 1. Authoritative price check, so the amount charged is the amount configured.
    let stripePrice;
    try {
      stripePrice = await stripe.prices.retrieve(priceId);
    } catch (error) {
      console.error('createInstructorSubscription: price lookup failed', error?.message);
      return Response.json({ error: 'The plan is temporarily unavailable. Please try again shortly.' }, { status: 503 });
    }

    const priceCheck = validateProPrice(stripePrice, billingPeriod);
    if (!priceCheck.ok) {
      console.error('createInstructorSubscription: price rejected', priceCheck.reason, priceId);
      return Response.json({ error: 'The plan is temporarily unavailable. Please try again shortly.' }, { status: 503 });
    }

    const price = {
      amount: priceCheck.amount,
      currency: priceCheck.currency,
      interval: priceCheck.interval,
      label: formatPriceLabel(priceCheck.amount, priceCheck.currency)
    };

    // 2. The instructor's own records.
    const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId: user.id });

    // 3. Customer resolved from our record, then a metadata match on Stripe.
    let customerId = records.find((r) => r.stripeCustomerId)?.stripeCustomerId || null;
    if (!customerId && user.email) {
      const existing = await stripe.customers.list({ email: user.email, limit: 10 });
      const match = existing.data.find((c) => !c.deleted && c.metadata?.userId === user.id);
      customerId = match?.id || null;
    }

    // 4. Authoritative provider state for this account.
    const stripeSubscriptions = [];
    let authoritative = false;
    if (customerId) {
      try {
        const list = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20 });
        stripeSubscriptions.push(...list.data);
        authoritative = true;
      } catch (error) {
        if (error?.code !== 'resource_missing') throw error;
        customerId = null;
      }
    }

    // Locally tracked subscriptions that are not on this customer are still checked.
    const trackedIds = records.map((r) => r.stripeSubscriptionId).filter(Boolean);
    for (const id of trackedIds) {
      if (stripeSubscriptions.some((s) => s.id === id)) continue;
      const tracked = await stripe.subscriptions.retrieve(id).catch((error) => {
        if (error?.code === 'resource_missing') return null;
        throw error;
      });
      if (tracked) stripeSubscriptions.push(tracked);
    }

    const eligibility = resolveCheckoutEligibility({ records, stripeSubscriptions, authoritative });
    if (eligibility.blocked) {
      return Response.json({
        error: eligibility.message,
        code: eligibility.code,
        subscriptionStatus: eligibility.stripeStatus
      }, { status: 409 });
    }

    // 5. Hand back an open session for this plan instead of creating another.
    if (customerId) {
      const sessions = await stripe.checkout.sessions.list({ customer: customerId, limit: 10 });
      const reusable = sessions.data.find((s) => isUsableCheckoutSession(s, {
        userId: user.id,
        priceId,
        nowMs: Date.now()
      }));
      if (reusable?.url) {
        await persistCustomer({ base44, records, user, customerId, billingPeriod });
        return Response.json({
          url: reusable.url,
          reused: true,
          trialDays: reusable.subscription_data?.trial_period_days ?? null,
          price
        });
      }
    }

    // 6. Trial eligibility from history only, never from the request.
    const trial = resolveTrialEligibility({ records, stripeSubscriptions });
    const trialDays = trial.eligible ? TRIAL_DAYS : 0;

    // 7. Customer creation, idempotent per instructor.
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.full_name || user.email,
        metadata: { userId: user.id }
      }, { idempotencyKey: buildCustomerIdempotencyKey(user.id) });
      customerId = customer.id;
    }

    // 8. Checkout session, idempotent per instructor, price and window.
    const baseUrl = Deno.env.get('PUBLIC_APP_BASE_URL') || 'http://localhost:5173';
    const params = buildCheckoutSessionParams({
      customerId,
      priceId,
      userId: user.id,
      billingPeriod,
      trialDays,
      baseUrl
    });
    const session = await stripe.checkout.sessions.create(params, {
      idempotencyKey: buildCheckoutIdempotencyKey(user.id, priceId, Date.now())
    });

    await persistCustomer({ base44, records, user, customerId, billingPeriod });

    return Response.json({ url: session.url, reused: false, trialDays, price });
  } catch (error) {
    const failure = classifyStripeError(error);
    console.error('createInstructorSubscription error:', error?.message);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}