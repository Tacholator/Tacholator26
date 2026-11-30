import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { resolveEntitlement } from '../../shared/entitlement.ts';

/**
 * Read-only: resolves the caller's subscription entitlement from every
 * subscription record they own, across Stripe, Apple and Google.
 *
 * The user id comes from the authenticated session and is never taken from the
 * request. Nothing is written: this is a derived view, not a payment record.
 */
export default async function (req) {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  const records = await base44.asServiceRole.entities.UserSubscription.filter({ userId: user.id });

  const entitlement = resolveEntitlement({
    userId: user.id,
    records,
    now: new Date(),
    environment: 'production'
  });

  return Response.json(entitlement);
}