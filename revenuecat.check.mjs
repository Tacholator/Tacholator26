/**
 * Isolated fixture checks for the RevenueCat integration.
 * No network, no entities, no provider access: every payload is invented here.
 *
 * Run with: node revenuecat.check.mjs
 */
import {
  verifyWebhookAuthorization,
  resolveEventIdentity,
  resolvePlan,
  normalizeSubscription,
  mapProviderStatus,
  buildSubscriptionRecord,
  shouldApplyEvent,
  verifyUserSubscriptions,
  parseTimestamp,
  eventTimestampMs,
  environmentOf,
  isSupportedEvent
} from './base44/shared/revenueCat.ts';
import { resolveEntitlement } from './base44/shared/entitlement.ts';

const SECRET = 'fixture_webhook_token_value';
const USER = '6b0010703fecfa2168eaf06c';
const OTHER_USER = '6b0010703fecfa2168eaf06d';
const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 1, 0, 0, 0);
const nowIso = new Date(now).toISOString();
const at = (offsetDays) => now + offsetDays * DAY;

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

/* ---------------------------------------------------------------- auth ---- */
check('auth: correct bearer token', verifyWebhookAuthorization(`Bearer ${SECRET}`, SECRET).ok, true);
check('auth: raw token accepted', verifyWebhookAuthorization(SECRET, SECRET).ok, true);
check('auth: wrong token', verifyWebhookAuthorization('Bearer nope', SECRET).reason, 'invalid_authorization');
check('auth: missing header', verifyWebhookAuthorization(null, SECRET).reason, 'missing_authorization');
check('auth: same-length wrong token', verifyWebhookAuthorization('Bearer xxxxxxxxxxxxxxxxxxxxxxxxxx', SECRET).ok, false);
check('auth: secret not configured', verifyWebhookAuthorization(`Bearer ${SECRET}`, '').ok, false);

/* ------------------------------------------------------------ identity ---- */
check('identity: base44 id', resolveEventIdentity({ app_user_id: USER }).userId, USER);
check('identity: anonymous', resolveEventIdentity({ app_user_id: '$RCAnonymousID:abc' }).reason, 'anonymous_identity');
check('identity: not a base44 id', resolveEventIdentity({ app_user_id: 'user-123' }).reason, 'invalid_identity');
check('identity: original differs', resolveEventIdentity({ app_user_id: USER, original_app_user_id: OTHER_USER }).reason, 'ambiguous_identity');
check('identity: alias of another account', resolveEventIdentity({ app_user_id: USER, aliases: [OTHER_USER] }).reason, 'ambiguous_identity');
check('identity: anonymous alias ignored', resolveEventIdentity({ app_user_id: USER, aliases: ['$RCAnonymousID:x'] }).reason, 'ok');

/* -------------------------------------------------------------- events ---- */
check('event: test supported', isSupportedEvent('TEST'), false);
check('event: renewal supported', isSupportedEvent('RENEWAL'), true);
check('event: unknown type refused', isSupportedEvent('SOMETHING_ELSE'), false);
check('event: timestamp ms', eventTimestampMs({ event_timestamp_ms: at(0) }), now);
check('event: timestamp missing', eventTimestampMs({}), null);
check('event: environment sandbox', environmentOf({ environment: 'SANDBOX' }), 'sandbox');
check('event: environment unknown', environmentOf({ environment: 'staging' }), null);

/* ------------------------------------------------------------ products ---- */
check('plan: apple monthly', resolvePlan('com.tacholator.app.instructorpro.monthly', 'app_store'), { provider: 'apple', billingPeriod: 'monthly' });
check('plan: apple yearly', resolvePlan('com.tacholator.app.instructorpro.yearly', 'APP_STORE'), { provider: 'apple', billingPeriod: 'yearly' });
check('plan: play store inactive', resolvePlan('instructor_pro:monthly', 'play_store'), null);
check('plan: unknown product', resolvePlan('com.example.other', 'app_store'), null);
check('plan: wrong store for apple id', resolvePlan('com.tacholator.app.instructorpro.monthly', 'stripe'), null);

/* --------------------------------------------------------- normalising ---- */
const appleBase = {
  id: 'rc_sub_1',
  store_subscription_identifier: 'apple_original_txn_1',
  product: { store_identifier: 'com.tacholator.app.instructorpro.monthly' },
  store: 'app_store',
  environment: 'production',
  status: 'active',
  auto_renewal_status: 'will_renew',
  current_period_start_at: at(-10),
  current_period_end_at: at(20)
};

const active = normalizeSubscription(appleBase);
check('normalise: provider', active.provider, 'apple');
check('normalise: environment', active.environment, 'production');
check('normalise: subscription id', active.providerSubscriptionId, 'apple_original_txn_1');
check('normalise: end bounded by period end', active.entitlementEndAt, new Date(at(20)).toISOString());
check('normalise: no cancellation', active.cancelAtPeriodEnd, false);
check('normalise: missing environment refused', normalizeSubscription({ ...appleBase, environment: undefined }), null);
check('normalise: google refused while inactive', normalizeSubscription({ ...appleBase, store: 'play_store', product: { store_identifier: 'instructor_pro:monthly' } }), null);
check('normalise: unknown status has no access token', mapProviderStatus('apple', 'mystery').status, 'none');
check('normalise: unknown status kept raw', mapProviderStatus('apple', 'mystery').providerStatus, 'mystery');
check('normalise: seconds parsed', parseTimestamp(1796083200), new Date(1796083200 * 1000).toISOString());

/* ------------------------------------------------------------- replay ---- */
check('replay: new record applies', shouldApplyEvent({ eventAtMs: now, eventId: 'e1' }, null).apply, true);
check('replay: duplicate skipped', shouldApplyEvent({ eventAtMs: now, eventId: 'e1' }, { providerEventId: 'e1', providerEventAt: nowIso }).reason, 'duplicate_event');
check('replay: stale skipped', shouldApplyEvent({ eventAtMs: at(-1), eventId: 'e0' }, { providerEventId: 'e1', providerEventAt: nowIso }).reason, 'stale_event');
check('replay: newer applies', shouldApplyEvent({ eventAtMs: at(1), eventId: 'e2' }, { providerEventId: 'e1', providerEventAt: nowIso }).apply, true);

/* ------------------------------------------------- resolver integration ---- */
const recordFor = (subscription) => buildSubscriptionRecord(USER, subscription, { verifiedAt: nowIso, eventId: 'e1', eventAtMs: now });
const resolve = (records) => resolveEntitlement({ userId: USER, records, now: new Date(now), environment: 'production' });

const production = resolve([recordFor(active)]);
check('resolver: production apple grants', production.grantsAccess, true);
check('resolver: provider reported', production.provider, 'apple');

const sandbox = resolve([recordFor(normalizeSubscription({ ...appleBase, environment: 'sandbox' }))]);
check('resolver: sandbox never grants', sandbox.grantsAccess, false);
check('resolver: sandbox ignored', sandbox.ignored[0].reason, 'sandbox');

const cancelled = normalizeSubscription({ ...appleBase, status: 'canceled', auto_renewal_status: 'will_not_renew' });
const cancelledResult = resolve([recordFor(cancelled)]);
check('resolver: cancellation keeps paid access', cancelledResult.grantsAccess, true);
check('resolver: cancellation flagged', cancelledResult.cancellationScheduled, true);
check('resolver: access ends at period end', cancelledResult.endsAt, new Date(at(20)).toISOString());

const lapsedCancelled = resolve([recordFor(normalizeSubscription({ ...appleBase, status: 'canceled', auto_renewal_status: 'will_not_renew', current_period_end_at: at(-1) }))]);
check('resolver: lapsed cancellation denies', lapsedCancelled.grantsAccess, false);

const trial = normalizeSubscription({ ...appleBase, status: 'trialing', trial_ends_at: at(2), current_period_end_at: at(2) });
const trialResult = resolve([recordFor(trial)]);
check('resolver: trial grants', trialResult.grantsAccess, true);
check('resolver: trial flagged', trialResult.trial, true);
check('resolver: trial recorded once', trial.trialConsumedAt !== null, true);

const expired = resolve([recordFor(normalizeSubscription({ ...appleBase, status: 'expired', current_period_end_at: at(-2) }))]);
check('resolver: expired denies', expired.grantsAccess, false);
check('resolver: expired state', expired.state, 'expired');

const refunded = resolve([recordFor(normalizeSubscription({ ...appleBase, status: 'revoked', current_period_end_at: at(20) }))]);
check('resolver: revocation denies immediately', refunded.grantsAccess, false);

const billingIssue = resolve([recordFor(normalizeSubscription({ ...appleBase, status: 'in_billing_retry' }))]);
check('resolver: billing retry denies', billingIssue.grantsAccess, false);

const grace = resolve([recordFor(normalizeSubscription({ ...appleBase, status: 'in_grace_period' }))]);
check('resolver: grace grants', grace.grantsAccess, true);

/* Stripe must keep working beside RevenueCat rows. */
const stripeRow = {
  id: 'stripe_row',
  userId: USER,
  provider: 'stripe',
  providerStatus: 'active',
  providerSubscriptionId: 'sub_stripe_1',
  environment: 'production',
  status: 'active',
  billingPeriod: 'monthly',
  entitlementEndAt: new Date(at(10)).toISOString(),
  lastVerifiedAt: nowIso
};
const mixed = resolve([stripeRow, recordFor(normalizeSubscription({ ...appleBase, environment: 'sandbox' }))]);
check('resolver: stripe access preserved', mixed.grantsAccess, true);
check('resolver: stripe still the winner', mixed.provider, 'stripe');

/* ------------------------------------------------------------- api client ---- */
const fakeFetch = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const okResult = await verifyUserSubscriptions({
  apiKey: 'sk_fixture',
  userId: USER,
  environment: 'production',
  fetchImpl: fakeFetch(200, { items: [appleBase, { ...appleBase, id: 'rc_sub_2', environment: 'sandbox', store_subscription_identifier: 'apple_original_txn_2' }] })
});
check('api: only the requested environment returned', okResult.subscriptions.length, 1);
check('api: sandbox row filtered out', okResult.subscriptions[0].environment, 'production');

const missingCustomer = await verifyUserSubscriptions({ apiKey: 'sk_fixture', userId: USER, environment: 'production', fetchImpl: fakeFetch(404, { message: 'Could not find customer' }) });
check('api: missing customer is empty, not an error', missingCustomer.ok, true);
check('api: missing customer has no subscriptions', missingCustomer.subscriptions.length, 0);

const apiFailure = await verifyUserSubscriptions({ apiKey: 'sk_fixture', userId: USER, environment: 'production', fetchImpl: fakeFetch(503, { message: 'upstream' }) });
check('api: provider failure is reported', apiFailure.ok, false);
check('api: provider failure triggers retry', apiFailure.status, 503);

const noKey = await verifyUserSubscriptions({ apiKey: '', userId: USER, environment: 'production', fetchImpl: fakeFetch(200, { items: [] }) });
check('api: missing key refused', noKey.ok, false);

const badId = await verifyUserSubscriptions({ apiKey: 'sk_fixture', userId: 'not-an-id', environment: 'production', fetchImpl: fakeFetch(200, { items: [] }) });
check('api: bad identity refused before the call', badId.error, 'invalid_user_id');

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
if (failures > 0) process.exitCode = 1;