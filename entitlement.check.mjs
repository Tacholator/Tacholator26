/**
 * Synthetic fixtures only. No provider is contacted and no app record is read.
 * Run with: node entitlement.check.mjs
 */
import assert from 'node:assert/strict';
import { resolveEntitlement } from './base44/shared/entitlement.ts';
import { isPaidUpgradeStatus } from './base44/shared/instructorSubscription.ts';
import { hasVerifiedPricing } from './src/lib/subscriptionPricing.js';
import { deriveLegacySubscriptionState } from './src/lib/subscriptionState.js';

const USER = 'user_1';
const NOW = new Date('2026-11-30T12:00:00.000Z');
const iso = (days) => new Date(NOW.getTime() + days * 86400000).toISOString();
const future = (days = 20) => iso(days);
const past = (days = 1) => iso(-days);

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, message: error.message });
    console.log(`FAIL ${name}\n   ${error.message}`);
  }
}

const stripe = (overrides = {}) => ({
  id: 'rec_stripe',
  userId: USER,
  provider: 'stripe',
  providerStatus: 'active',
  providerSubscriptionId: 'sub_123',
  environment: 'production',
  billingPeriod: 'monthly',
  currentPeriodStartAt: past(10),
  currentPeriodEndAt: future(20),
  lastVerifiedAt: NOW.toISOString(),
  updated_date: NOW.toISOString(),
  ...overrides
});

const apple = (overrides = {}) => ({
  id: 'rec_apple',
  userId: USER,
  provider: 'apple',
  providerStatus: 'ACTIVE',
  providerSubscriptionId: '2000000001',
  environment: 'production',
  billingPeriod: 'yearly',
  entitlementEndAt: future(200),
  lastVerifiedAt: NOW.toISOString(),
  ...overrides
});

const google = (overrides = {}) => ({
  id: 'rec_google',
  userId: USER,
  provider: 'google',
  providerStatus: 'SUBSCRIPTION_STATE_ACTIVE',
  providerSubscriptionId: 'purchase-token-1',
  environment: 'production',
  entitlementEndAt: future(15),
  lastVerifiedAt: NOW.toISOString(),
  ...overrides
});

const resolve = (records, options = {}) =>
  resolveEntitlement({ userId: USER, records, now: NOW, environment: 'production', ...options });

check('valid Stripe subscription grants access', () => {
  const result = resolve([stripe()]);
  assert.equal(result.state, 'valid');
  assert.equal(result.grantsAccess, true);
  assert.equal(result.provider, 'stripe');
  assert.equal(result.endsAt, future(20));
  assert.equal(result.evaluatedAt, NOW.toISOString());
});

check('fully discounted annual subscription is preserved', () => {
  const result = resolve([
    stripe({ billingPeriod: 'yearly', currentPeriodEndAt: future(300), amountGbp: 0, totalPriceGbp: 0 })
  ]);
  assert.equal(result.state, 'valid');
  assert.equal(result.billingPeriod, 'yearly');
});

check('valid trial grants access', () => {
  const result = resolve([stripe({ providerStatus: 'trialing', trialEndAt: future(2) })]);
  assert.equal(result.state, 'valid');
  assert.equal(result.trial, true);
  assert.equal(result.trialEndsAt, future(2));
});

check('expired trial does not grant access', () => {
  const result = resolve([stripe({ providerStatus: 'trialing', trialEndAt: past(1) })]);
  assert.equal(result.state, 'expired');
  assert.equal(result.grantsAccess, false);
  assert.equal(result.providers[0].reason, 'trial_ended');
});

check('expired active record does not grant access', () => {
  const result = resolve([stripe({ currentPeriodEndAt: past(1) })]);
  assert.equal(result.state, 'expired');
  assert.equal(result.providers[0].reason, 'period_ended');
});

check('scheduled cancellation keeps access until the termination date', () => {
  const result = resolve([stripe({ cancelAtPeriodEnd: true, currentPeriodEndAt: future(9) })]);
  assert.equal(result.state, 'valid');
  assert.equal(result.cancellationScheduled, true);
  assert.equal(result.endsAt, future(9));
});

check('immediate cancellation ends access', () => {
  const result = resolve([stripe({ providerStatus: 'canceled', currentPeriodEndAt: future(9), cancelledAt: NOW.toISOString() })]);
  assert.equal(result.state, 'expired');
  assert.equal(result.grantsAccess, false);
  assert.equal(result.providers[0].reason, 'status_canceled');
});

check('past due subscription does not grant access automatically', () => {
  const result = resolve([
    stripe({ providerStatus: 'past_due', currentPeriodEndAt: future(9), graceEndAt: future(3) })
  ]);
  assert.equal(result.state, 'expired');
  assert.equal(result.providers[0].reason, 'status_past_due');
});

check('unknown provider status never grants access', () => {
  const result = resolve([stripe({ providerStatus: 'teleported', currentPeriodEndAt: future(30) })]);
  assert.equal(result.state, 'expired');
  assert.equal(result.providers[0].reason, 'unknown_status');
});

check('missing or invalid dates never grant access', () => {
  const invalid = resolve([stripe({ currentPeriodEndAt: 'not-a-date' })]);
  assert.equal(invalid.state, 'expired');
  assert.equal(invalid.providers[0].reason, 'missing_dates');

  const missing = resolve([stripe({ currentPeriodEndAt: undefined, entitlementEndAt: undefined })]);
  assert.equal(missing.state, 'expired');
  assert.equal(missing.providers[0].reason, 'missing_dates');

  const badTrial = resolve([stripe({ providerStatus: 'trialing', trialEndAt: 'soon' })]);
  assert.equal(badTrial.state, 'expired');
  assert.equal(badTrial.providers[0].reason, 'missing_dates');
});

check('Apple-only entitlement is valid', () => {
  const result = resolve([apple()]);
  assert.equal(result.state, 'valid');
  assert.equal(result.provider, 'apple');
  assert.equal(result.billingPeriod, 'yearly');
});

check('Google-only entitlement is valid', () => {
  const result = resolve([google()]);
  assert.equal(result.state, 'valid');
  assert.equal(result.provider, 'google');
  assert.equal(result.providers[0].status, 'active');
});

check('simultaneous valid subscriptions across providers resolve once', () => {
  const result = resolve([stripe(), apple()]);
  assert.equal(result.state, 'valid');
  assert.equal(result.providers.length, 2);
  assert.equal(result.providers.every((provider) => provider.grantsAccess), true);
  // The later end date wins, so the reported access window is the widest one.
  assert.equal(result.provider, 'apple');
  assert.equal(result.endsAt, future(200));
});

check('one provider expiring keeps access from another', () => {
  const result = resolve([stripe({ currentPeriodEndAt: past(3) }), google()]);
  assert.equal(result.state, 'valid');
  assert.equal(result.provider, 'google');
});

check('all providers expired means no access', () => {
  const result = resolve([
    stripe({ currentPeriodEndAt: past(3) }),
    apple({ entitlementEndAt: past(2) })
  ]);
  assert.equal(result.state, 'expired');
  assert.equal(result.grantsAccess, false);
  assert.equal(result.providers.length, 2);
});

check('duplicate provider records use the newest verified state', () => {
  const older = stripe({ id: 'rec_old', providerStatus: 'active', lastVerifiedAt: past(5), updated_date: past(5) });
  const newer = stripe({
    id: 'rec_new',
    providerSubscriptionId: 'sub_999',
    providerStatus: 'canceled',
    currentPeriodEndAt: future(40),
    lastVerifiedAt: past(1),
    updated_date: past(1)
  });
  const result = resolve([older, newer]);
  assert.equal(result.state, 'expired');
  assert.equal(result.providers.length, 1);
  assert.equal(result.providers[0].recordId, 'rec_new');
});

check('a placeholder row cannot shadow a real subscription', () => {
  const placeholder = {
    id: 'rec_placeholder',
    userId: USER,
    status: 'none',
    updated_date: NOW.toISOString(),
    created_date: NOW.toISOString()
  };
  const result = resolve([placeholder, stripe({ lastVerifiedAt: past(2) })]);
  assert.equal(result.state, 'valid');
  assert.equal(result.providers[0].recordId, 'rec_stripe');
});

check('sandbox purchases are excluded from production entitlements', () => {
  const result = resolve([stripe({ environment: 'sandbox' })]);
  assert.equal(result.state, 'none');
  assert.equal(result.grantsAccess, false);
  assert.deepEqual(result.ignored, [{ recordId: 'rec_stripe', reason: 'sandbox' }]);
});

check('deleted or mismatched application user gets nothing', () => {
  const otherUser = resolve([stripe({ userId: 'user_2' })]);
  assert.equal(otherUser.state, 'none');
  assert.equal(otherUser.grantsAccess, false);

  const noUser = resolve([stripe()], { userId: null });
  assert.equal(noUser.state, 'none');

  const deleted = resolve([]);
  assert.equal(deleted.state, 'none');
});

check('grace needs explicit provider state with a verified end', () => {
  const appleGrace = resolve([apple({ providerStatus: 'BILLING_GRACE_PERIOD', entitlementEndAt: future(4) })]);
  assert.equal(appleGrace.state, 'valid');

  const googleGrace = resolve([google({ providerStatus: 'IN_GRACE_PERIOD', graceEndAt: future(2) })]);
  assert.equal(googleGrace.state, 'valid');

  const legacyGrace = resolve([{ id: 'rec_legacy_grace', userId: USER, status: 'grace', graceEndAt: future(5) }]);
  assert.equal(legacyGrace.state, 'expired');
  assert.equal(legacyGrace.providers[0].reason, 'grace_unverified');
});

check('unsupported providers are ignored', () => {
  const result = resolve([stripe({ provider: 'revenuecat' })]);
  assert.equal(result.state, 'none');
  assert.equal(result.ignored[0].reason, 'unsupported_provider');
});

check('legacy records without provider fields still resolve', () => {
  const result = resolve([
    {
      id: 'rec_legacy',
      userId: USER,
      status: 'active',
      billingPeriod: 'monthly',
      currentPeriodEndAt: future(12)
    }
  ]);
  assert.equal(result.state, 'valid');
  assert.equal(result.provider, 'stripe');
});

check('an incomplete upgrade is not a paid upgrade', () => {
  assert.equal(isPaidUpgradeStatus('active'), true);
  assert.equal(isPaidUpgradeStatus('trialing'), true);
  assert.equal(isPaidUpgradeStatus('past_due'), false);
  assert.equal(isPaidUpgradeStatus('incomplete'), false);
  assert.equal(isPaidUpgradeStatus('canceled'), false);
  assert.equal(isPaidUpgradeStatus(undefined), false);
});

check('purchasing is closed without verified pricing', () => {
  assert.equal(hasVerifiedPricing(null), false);
  assert.equal(hasVerifiedPricing({}), false);
  assert.equal(hasVerifiedPricing({ monthly: { amount: 999, label: '£9.99' } }), false);
  assert.equal(hasVerifiedPricing({ monthly: { amount: 999, label: '£9.99' }, yearly: { amount: 9999, label: '£99.99' } }), true);
});

check('the client view no longer treats an elapsed trial as active', () => {
  const nowMs = NOW.getTime();
  const live = deriveLegacySubscriptionState({ status: 'trialing', trialEndAt: future(1) }, nowMs);
  assert.equal(live.state, 'valid');

  const lapsed = deriveLegacySubscriptionState({ status: 'trialing', trialEndAt: past(1) }, nowMs);
  assert.equal(lapsed.state, 'expired');
  assert.equal(lapsed.trialEnded, true);

  const undated = deriveLegacySubscriptionState({ status: 'trialing' }, nowMs);
  assert.equal(undated.state, 'expired');
  assert.equal(undated.trialEnded, false);

  assert.equal(deriveLegacySubscriptionState({ status: 'active' }, nowMs).state, 'valid');
  assert.equal(deriveLegacySubscriptionState({ status: 'grace' }, nowMs).state, 'grace');
  assert.equal(deriveLegacySubscriptionState(null, nowMs).state, 'none');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.log(` - ${failure.name}: ${failure.message}`);
  process.exit(1);
}