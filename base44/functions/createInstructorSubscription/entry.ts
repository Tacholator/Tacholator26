import { createClientFromRequest } from 'npm:@base44/sdk@0.8.64';
import Stripe from 'npm:stripe@17.5.0';
import {
  BILLING_PERIODS,
  TRIAL_DAYS,
  isSupportedBillingPeriod,
  selectStripeCustomerRecord,
  resolveTrialEligibility,
  validateProPrice,
  formatPriceLabel,
  buildCheckoutSessionParams,
  buildCheckoutIdempotencyKey,
  buildCustomerIdempotencyKey,
  classifyStripeError
} from '../../shared/instructorSubscription.ts';
import {
  collectStripeEvidence,
  collectRevenueCatEvidence,
  resolvePurchaseVerdict
} from '../../shared/purchaseVerification.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

/**
 * Stripe checkout codes kept from the previous implementation so existing
 * clients keep matching on the same values.
 */
const BLOCKED_CODES = {
  existing_subscription: 'subscription_exists',
  billing_issue: 'subscription_billing_issue',
  pending_purchase: 'subscription_purchase_pending',
  checkout_outstanding: 'checkout_already_open'
};

/**
 * Stores the verified customer on the instructor's own record.
 * Only the customer id and billing period are written: status and period dates
 * always come from the webhook, never from a checkout attempt.
 */
async function persistCustomer({ base44, records, user, customerId, billingPeriod }) {
  const record = selectStripeCustomerRecord(
    records, user.id, customerId
  );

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
    provider: 'stripe',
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
    // caller sends for those is ever used, including any eligibility verdict.
    const priceId = BILLING_PERIODS[billingPeriod];
    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), {
      apiVersion: STRIPE_API_VERSION,
      timeout: 10000,
      maxNetworkRetries: 1
    });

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

    const verificationFailure = (reason: string) => {
      console.warn('createInstructorSubscription: verification blocked', reason);

      return Response.json({
        error: 'We could not verify your subscription history. Please try again later or contact support.',
        code: 'subscription_verification_unavailable'
      }, { status: 503 });
    };

    // 3. Both providers are read before any purchase is allowed.
    const now = new Date();

    const [stripeEvidence, revenuecat] = await Promise.all([
      collectStripeEvidence({ stripe, user, records }),
      collectRevenueCatEvidence({ user, now })
    ]);

    const verdict = resolvePurchaseVerdict({
      target: 'stripe',
      requestedBillingPeriod: billingPeriod,
      userId: user.id,
      stripe: stripeEvidence,
      revenuecat,
      records,
      now
    });

    if (!verdict.eligible) {
      if (verdict.reason === 'verification_unavailable') {
        return verificationFailure(verdict.message);
      }

      const code = verdict.openCheckouts > 1
        ? 'multiple_open_checkouts'
        : (BLOCKED_CODES[verdict.reason] || 'subscription_not_eligible');

      return Response.json({ error: verdict.message, code }, { status: 409 });
    }

    // 4. A verified checkout for this exact plan is handed back, never duplicated.
    if (verdict.action === 'resume_checkout' && verdict.resumeCheckout?.url && verdict.stripeCustomerId) {
      await persistCustomer({
        base44, records, user, customerId: verdict.stripeCustomerId, billingPeriod
      });

      return Response.json({
        url: verdict.resumeCheckout.url,
        reused: true,
        trialDays: null,
        price
      });
    }

    // 5. Trial eligibility from history only, never from the request.
    let customerId = verdict.stripeCustomerId;

    const trial = resolveTrialEligibility({
      records,
      stripeSubscriptions: stripeEvidence.subscriptions
    });
    const trialDays = trial.eligible ? TRIAL_DAYS : 0;

    // 6. Customer creation, idempotent per instructor.
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.full_name || user.email,
        metadata: { userId: user.id }
      }, { idempotencyKey: buildCustomerIdempotencyKey(user.id) });
      customerId = customer.id;
    }

    // 7. Checkout session, idempotent per instructor, price and window.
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