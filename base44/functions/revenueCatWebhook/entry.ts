import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import {
  verifyWebhookAuthorization,
  resolveEventIdentity,
  eventTypeOf,
  eventTimestampMs,
  environmentOf,
  isSupportedEvent,
  verifyUserSubscriptions,
  buildSubscriptionRecord,
  shouldApplyEvent,
  isBase44UserId,
  RC_PROJECT_ID
} from '../../shared/revenueCat.ts';

/**
 * RevenueCat V2 webhook.
 *
 * The payload is treated as a notification, never as proof of entitlement: every
 * event triggers a read of authoritative state from RevenueCat, and only that
 * verified state is stored. All writes use service-role access, so no browser can
 * create or change a subscription record.
 *
 * Responses:
 *  - 401 when the authorization header is missing or wrong;
 *  - 500 when RevenueCat cannot be reached, so the delivery is retried;
 *  - 200 for anything already settled, including ignored events, because a
 *    permanent condition should not be retried.
 */
export default async function (req) {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  const webhookSecret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET');
  const authorization = verifyWebhookAuthorization(req.headers.get('authorization'), webhookSecret ?? '');
  if (!authorization.ok) {
    // The header value and the secret are never echoed back.
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let payload: any = null;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const event = payload?.event ?? null;
  if (!event || typeof event !== 'object') {
    return Response.json({ error: 'Missing event' }, { status: 400 });
  }

  const type = eventTypeOf(event);

  // A dashboard test proves the endpoint and the authorization header only.
  if (type === 'TEST') {
    return Response.json({ received: true, test: true, writes: 0 });
  }

  if (!isSupportedEvent(type)) {
    return Response.json({ received: true, ignored: 'unsupported_event', writes: 0 });
  }

  const identity = resolveEventIdentity(event);
  if (!identity.userId) {
    return Response.json({ received: true, ignored: identity.reason, writes: 0 });
  }

  const environment = environmentOf(event);
  if (!environment) {
    return Response.json({ received: true, ignored: 'unknown_environment', writes: 0 });
  }

  const base44 = createClientFromRequest(req);

  // An identity RevenueCat knows but this app does not is refused, never created.
  const users = await base44.asServiceRole.entities.User.filter({ id: identity.userId });
  if (!Array.isArray(users) || users.length === 0) {
    return Response.json({ received: true, ignored: 'unknown_user', writes: 0 });
  }

  const apiKey = Deno.env.get('REVENUECAT_SECRET_API_KEY');
  const verified = await verifyUserSubscriptions({
    apiKey: apiKey ?? '',
    userId: identity.userId,
    environment,
    projectId: RC_PROJECT_ID
  });

  if (!verified.ok) {
    // Ask RevenueCat to redeliver rather than storing unverified state.
    return Response.json({ error: 'verification_unavailable', reason: verified.error }, { status: 500 });
  }

  const eventId = typeof event.id === 'string' && event.id ? event.id : null;
  const eventAtMs = eventTimestampMs(event);
  const recordMeta = { verifiedAt: new Date().toISOString(), eventId, eventAtMs };

  let written = 0;
  let skipped = 0;

  for (const subscription of verified.subscriptions) {
    // Identity of a stored record: one row per provider subscription per
    // environment, so sandbox state can never overwrite production state.
    const existing = await base44.asServiceRole.entities.UserSubscription.filter({
      userId: identity.userId,
      provider: subscription.provider,
      providerSubscriptionId: subscription.providerSubscriptionId,
      environment: subscription.environment
    });

    const current = Array.isArray(existing) && existing.length ? existing[0] : null;
    const decision = shouldApplyEvent({ eventAtMs, eventId }, current);
    if (!decision.apply) {
      skipped++;
      continue;
    }

    const record = buildSubscriptionRecord(identity.userId, subscription, recordMeta);

    if (current) {
      await base44.asServiceRole.entities.UserSubscription.update(current.id, record);
    } else {
      await base44.asServiceRole.entities.UserSubscription.create(record);
    }
    written++;
  }

  // A transfer moves the subscription to the destination above. The previous
  // holder is not revoked here: their stored record already ends at its verified
  // period end, and inventing a revocation would be fabricating provider data.
  const transferredFrom = Array.isArray(event.transferred_from) ? event.transferred_from : [];
  const transferSources = transferredFrom.filter(isBase44UserId).slice(0, 3);

  return Response.json({
    received: true,
    event: type,
    environment,
    verified: verified.subscriptions.length,
    written,
    skipped,
    transferSources: transferSources.length
  });
}