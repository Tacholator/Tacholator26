import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import { BILLING_PERIODS, validateProPrice, formatPriceLabel, classifyStripeError } from '../../shared/instructorSubscription.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

/**
 * Read-only: returns the amounts actually configured on the Stripe prices, so the
 * offer shown before payment matches what Stripe will charge. Never writes.
 */
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });
    const result = { monthly: null, yearly: null };

    for (const period of ['monthly', 'yearly']) {
      try {
        const stripePrice = await stripe.prices.retrieve(BILLING_PERIODS[period]);
        const check = validateProPrice(stripePrice, period);
        if (check.ok) {
          result[period] = {
            amount: check.amount,
            currency: check.currency,
            interval: check.interval,
            label: formatPriceLabel(check.amount, check.currency)
          };
        }
      } catch (error) {
        console.error('getInstructorPlanPricing: price lookup failed', period, error?.message);
      }
    }

    return Response.json(result);
  } catch (error) {
    const failure = classifyStripeError(error);
    console.error('getInstructorPlanPricing error:', error?.message);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}