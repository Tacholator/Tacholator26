import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import Stripe from 'npm:stripe@17.5.0';
import { customerBelongsToUser, classifyStripeError } from '../../shared/instructorSubscription.ts';

const STRIPE_API_VERSION = '2024-11-20.acacia';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') {
      return Response.json({ error: 'Only instructors can manage an Instructor Pro subscription.' }, { status: 403 });
    }

    // The customer is always taken from the caller's own record, never from the request.
    const records = await base44.entities.UserSubscription.filter({ userId: user.id });
    const record = records.find((r) => r.stripeCustomerId);

    if (!record) {
      return Response.json({ error: 'No subscription or Stripe customer found.' }, { status: 404 });
    }

    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'), { apiVersion: STRIPE_API_VERSION });
    const customer = await stripe.customers.retrieve(record.stripeCustomerId).catch((error) => {
      if (error?.code === 'resource_missing') return null;
      throw error;
    });

    if (!customer || customer.deleted) {
      return Response.json({ error: 'Billing profile not found. Please start a subscription first.' }, { status: 404 });
    }

    if (!customerBelongsToUser(customer, user.id)) {
      return Response.json({ error: 'This billing profile does not belong to your account.' }, { status: 403 });
    }

    const baseUrl = Deno.env.get('PUBLIC_APP_BASE_URL') || 'http://localhost:5173';
    const portalSession = await stripe.billingPortal.sessions.create({
      customer: customer.id,
      return_url: `${baseUrl}/InstructorSubscription`
    });

    return Response.json({ url: portalSession.url });
  } catch (error) {
    const failure = classifyStripeError(error);
    console.error('createStripeCustomerPortalSession error:', error?.message);
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}