import { createClientFromRequest } from 'npm:@base44/sdk@0.8.64';
import Stripe from 'npm:stripe@17.5.0';
import { isSupportedBillingPeriod } from '../../shared/instructorSubscription.ts';
import {
  collectStripeEvidence,
  collectRevenueCatEvidence,
  resolvePurchaseVerdict
} from '../../shared/purchaseVerification.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

/**
 * Read-only Instructor Pro purchase eligibility.
 *
 * One answer for both the Stripe web checkout and the native RevenueCat
 * preflight, taken from the shared purchase verification process so the two
 * paths cannot disagree. It never writes, never starts a purchase and never
 * modifies provider configuration.
 *
 * Optional body:
 *   target:          'stripe' (default) or 'native'
 *   billingPeriod:   'monthly' or 'yearly', required to resume a web checkout
 */
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    // Instructors are the only accounts that can hold Instructor Pro.
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can check purchase eligibility.' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const target = body?.target === 'native' ? 'native' : 'stripe';
    const requestedBillingPeriod = isSupportedBillingPeriod(body?.billingPeriod)
      ? body.billingPeriod
      : null;

    // Identity is the authenticated session. Any user id in the body is ignored.
    const now = new Date();
    const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId: user.id });

    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    const stripe = stripeKey
      ? new Stripe(stripeKey, {
          apiVersion: STRIPE_API_VERSION,
          timeout: 10000,
          maxNetworkRetries: 1
        })
      : null;

    const [stripeEvidence, revenuecat] = await Promise.all([
      collectStripeEvidence({ stripe, user, records }),
      collectRevenueCatEvidence({ user, now })
    ]);

    const verdict = resolvePurchaseVerdict({
      target,
      requestedBillingPeriod,
      userId: user.id,
      stripe: stripeEvidence,
      revenuecat,
      records,
      now
    });

    return Response.json({
      eligible: verdict.eligible,
      reason: verdict.reason,
      action: verdict.action,
      message: verdict.message,
      existingSubscription: verdict.existingSubscription,
      resumeCheckout: verdict.resumeCheckout,
      target,
      verification: verdict.verification,
      // Internal reason codes for the instructor's own support requests.
      verificationDetail: {
        stripe: stripeEvidence.ok ? null : stripeEvidence.reason,
        revenuecat: revenuecat.reason
      },
      environment: 'production',
      checkedAt: now.toISOString()
    });
  } catch (error) {
    console.error('getInstructorPurchaseEligibility error:', error?.message);
    return Response.json({ error: 'Could not check purchase eligibility.' }, { status: 500 });
  }
}