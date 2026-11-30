/**
 * Synthetic validation for the unified subscription entitlement path.
 *
 * No network, no live provider, no app records: every fixture below is invented.
 * Run with: node entitlement.check.mjs
 */

import { resolveEntitlement } from './base44/shared/entitlement.ts';
import { resolveUpgradeSettlement } from './base44/shared/instructorSubscription.ts';
import {
  buildStripeProviderFields,
  resolveInvoicePeriodEnd
} from './base44/shared/subscriptionSync.ts';

const USER = 'user_1';
const NOW = '2026-11-30T12:00:00Z';
const RECENT = '2026-11-30T11:00:00Z';
const FUTURE = '2026-12-30T00:00:00Z';
const PAST = '2026-11-01T00:00:00Z';
const PRO_PRICE = 'price_1TJfuF2aulA4vtEcDoXVjjjN';

let seq = 0;
function rec(overrides = {}) {
  seq += 1;
  return {
    id: `rec_${seq}`,
    userId: USER,
    provider: 'stripe',
    environment: 'production',
    providerStatus: 'active',
    providerSubscriptionId: 'sub_a',
    lastVerifiedAt: RECENT,
    entitlementEndAt: FUTURE,
    currentPeriodEndAt: FUTURE,
    status: 'active',
    ...overrides
  };
}

const resolve = (records, extra = {}) => resolveEntitlement({ userId: USER, records, now: NOW, ...extra });

const results = [];
function check(name, condition) {
  results.push({ name, pass: !!condition });
}

/* 1. Multiple distinct subscriptions from the same provider ----------------- */
const multi = resolve([
  rec({
    providerSubscriptionId: 'sub_old',
    providerStatus: 'canceled',
    status: 'cancelled',
    providerEventAt: '2026-11-29T00:00:00Z',
    lastVerifiedAt: '2026-11-29T00:00:00Z',
    entitlementEndAt: PAST,
    currentPeriodEndAt: PAST
  }),
  rec({ providerSubscriptionId: 'sub_new' })
]);
check(
  'a newer cancelled subscription does not invalidate a separate active one',
  multi.grantsAccess && multi.subscriptions.length === 2 && multi.provider === 'stripe'
);

/* 2. Duplicate records representing the same subscription ------------------- */
const duplicate = resolve([
  rec({
    providerSubscriptionId: 'sub_dup',
    providerStatus: 'active',
    providerEventAt: '2026-11-20T00:00:00Z',
    lastVerifiedAt: '2026-11-20T00:00:00Z'
  }),
  rec({
    providerSubscriptionId: 'sub_dup',
    providerStatus: 'canceled',
    status: 'cancelled',
    providerEventAt: '2026-11-25T00:00:00Z',
    lastVerifiedAt: '2026-11-25T00:00:00Z',
    entitlementEndAt: PAST,
    currentPeriodEndAt: PAST
  })
]);
check(
  'duplicate representations of one subscription resolve to the newest verified state',
  !duplicate.grantsAccess && duplicate.state === 'expired'
);

/* 3. Revoked subscription with an older active record ---------------------- */
const revoked = resolve([
  rec({
    provider: 'apple',
    providerSubscriptionId: 'apple_1',
    providerStatus: 'active',
    providerEventAt: '2026-11-10T00:00:00Z',
    lastVerifiedAt: '2026-11-10T00:00:00Z'
  }),
  rec({
    provider: 'apple',
    providerSubscriptionId: 'apple_1',
    providerStatus: 'revoked',
    providerEventAt: '2026-11-28T00:00:00Z',
    lastVerifiedAt: '2026-11-28T00:00:00Z'
  })
]);
check(
  'a newer verified revocation invalidates the older active representation',
  !revoked.grantsAccess && revoked.subscriptions[0].reason === 'status_revoked'
);

/* 4. Production and sandbox records sharing a subscription identifier ------ */
const splitEnvironment = resolve([
  rec({ providerSubscriptionId: 'sub_shared' }),
  rec({
    providerSubscriptionId: 'sub_shared',
    environment: 'sandbox',
    providerStatus: 'canceled',
    status: 'cancelled',
    entitlementEndAt: PAST,
    currentPeriodEndAt: PAST
  })
]);
check(
  'production and sandbox records sharing an identifier stay separate',
  splitEnvironment.grantsAccess && splitEnvironment.ignored.some((entry) => entry.reason === 'sandbox')
);

const sandboxOnly = resolve([rec({ providerSubscriptionId: 'sub_shared', environment: 'sandbox' })]);
check('a sandbox record alone never grants production access', !sandboxOnly.grantsAccess && sandboxOnly.state === 'none');

/* 5. Unverified legacy records -------------------------------------------- */
const legacyBare = resolve([
  { id: 'legacy_1', userId: USER, status: 'active', currentPeriodEndAt: FUTURE, stripeSubscriptionId: 'sub_legacy' }
]);
check(
  'an unverified legacy record grants no access',
  !legacyBare.grantsAccess && legacyBare.state === 'none' && legacyBare.ignored[0].reason === 'environment_unverified'
);

const legacyWithEnvironment = resolve([
  { id: 'legacy_2', userId: USER, status: 'active', environment: 'production', currentPeriodEndAt: FUTURE }
]);
check(
  'a legacy record without provider state grants no access even with an environment',
  !legacyWithEnvironment.grantsAccess && legacyWithEnvironment.ignored[0].reason === 'unverified_no_provider_state'
);

const legacyAndVerified = resolve([
  { id: 'legacy_3', userId: USER, status: 'active', environment: 'production', providerSubscriptionId: 'sub_mix' },
  rec({ providerSubscriptionId: 'sub_mix' })
]);
check(
  'an unverified row cannot invalidate a verified record of the same subscription',
  legacyAndVerified.grantsAccess && legacyAndVerified.subscriptions.length === 1
);

/* 6. Missed renewal notification ------------------------------------------ */
const missedRenewal = resolve([
  rec({ providerStatus: 'active', entitlementEndAt: PAST, currentPeriodEndAt: PAST })
]);
check(
  'a missed renewal ends access at the verified period end',
  !missedRenewal.grantsAccess && missedRenewal.subscriptions[0].reason === 'period_ended'
);

/* 7. Stale provider verification ------------------------------------------ */
const stale = resolve([rec({ lastVerifiedAt: '2026-11-20T00:00:00Z' })]);
check(
  'stale verification is reported but stays bounded by the verified end date',
  stale.grantsAccess && stale.stale === true
);

/* 8. Provider outage ------------------------------------------------------ */
const outageWithinEnd = resolve([
  rec({ lastVerifiedAt: '2026-11-29T00:00:00Z', entitlementEndAt: '2026-12-05T00:00:00Z', currentPeriodEndAt: '2026-12-05T00:00:00Z' })
]);
const outagePastEnd = resolve([
  rec({ lastVerifiedAt: '2026-11-01T00:00:00Z', entitlementEndAt: PAST, currentPeriodEndAt: PAST })
]);
check(
  'an outage neither extends nor revokes a verified entitlement',
  outageWithinEnd.grantsAccess && !outagePastEnd.grantsAccess
);

/* 9. Failed or pending upgrade payment ------------------------------------ */
check(
  'an open proration invoice is not a paid upgrade',
  resolveUpgradeSettlement({ status: 'active' }, { status: 'open', amount_due: 9900, amount_paid: 0 }).settled === false
);
check(
  'a paid proration invoice settles the upgrade',
  resolveUpgradeSettlement({ status: 'active' }, { status: 'paid', amount_due: 9900, amount_paid: 9900 }).settled === true
);
check(
  'an uncollectible invoice does not settle the upgrade',
  resolveUpgradeSettlement({ status: 'active' }, { status: 'uncollectible', amount_due: 9900, amount_paid: 0 }).settled === false
);
check(
  'an incomplete subscription without payment evidence does not settle',
  resolveUpgradeSettlement({ status: 'incomplete' }, null).settled === false
);

/* 10. Existing fully discounted annual subscription ----------------------- */
const discounted = resolve([
  rec({
    billingPeriod: 'yearly',
    providerStatus: 'active',
    entitlementEndAt: '2027-11-30T00:00:00Z',
    currentPeriodEndAt: '2027-11-30T00:00:00Z'
  })
]);
check(
  'a fully discounted annual subscription keeps access',
  discounted.grantsAccess && discounted.billingPeriod === 'yearly'
);
check(
  'a zero-value paid invoice counts as settled',
  resolveUpgradeSettlement({ status: 'active' }, { status: 'paid', amount_due: 0, amount_paid: 0 }).settled === true
);

/* Provider fields written from verified Stripe payloads ------------------- */
const unknownStatusFields = buildStripeProviderFields(
  {
    id: 'sub_unknown',
    status: 'some_future_state',
    livemode: true,
    items: { data: [{ price: { id: PRO_PRICE, product: 'prod_pro' }, current_period_end: 1798761600 }] }
  },
  { verifiedAt: RECENT }
);
check(
  'an unknown provider status carries no entitlement end',
  unknownStatusFields.entitlementEndAt === null && unknownStatusFields.providerStatus === 'some_future_state'
);
check(
  'the provider environment comes from livemode, not from an assumption',
  unknownStatusFields.environment === 'production'
);

const unknownEnvironmentFields = buildStripeProviderFields(
  {
    id: 'sub_no_livemode',
    status: 'active',
    items: { data: [{ price: { id: PRO_PRICE, product: 'prod_pro' }, current_period_end: 1798761600 }] }
  },
  { verifiedAt: RECENT }
);
check(
  'an unknown provider environment stays unknown',
  unknownEnvironmentFields.environment === null
);
check(
  'a recognised status carries the provider period end',
  unknownEnvironmentFields.entitlementEndAt === new Date(1798761600 * 1000).toISOString()
);

const trialFields = buildStripeProviderFields(
  {
    id: 'sub_trial',
    status: 'trialing',
    livemode: true,
    trial_start: 1764547200,
    trial_end: 1764806400,
    items: { data: [{ price: { id: PRO_PRICE, product: 'prod_pro' }, current_period_end: 1764806400 }] }
  },
  { verifiedAt: RECENT }
);
check(
  'trial consumption and the trial end come from the provider',
  trialFields.trialConsumedAt === new Date(1764547200 * 1000).toISOString() &&
    trialFields.entitlementEndAt === new Date(1764806400 * 1000).toISOString()
);

check(
  'the paid-through date comes from the invoice line',
  resolveInvoicePeriodEnd({ lines: { data: [{ period: { end: 1798761600 } }] } }) ===
    new Date(1798761600 * 1000).toISOString()
);
check('a paid-through date is never invented', resolveInvoicePeriodEnd({}) === null);

/* Unknown provider status never preserves an entitlement ------------------ */
const unknownStatus = resolve([
  rec({ providerStatus: 'some_future_state', entitlementEndAt: '2099-01-01T00:00:00Z' })
]);
check(
  'an unknown provider status never preserves an entitlement',
  !unknownStatus.grantsAccess && unknownStatus.subscriptions[0].reason === 'unknown_status'
);

/* A missing environment is not verified production ----------------------- */
const missingEnvironment = resolve([
  {
    id: 'rec_no_env',
    userId: USER,
    provider: 'stripe',
    providerStatus: 'active',
    lastVerifiedAt: RECENT,
    entitlementEndAt: FUTURE,
    currentPeriodEndAt: FUTURE,
    status: 'active'
  }
]);
check(
  'a missing environment is not treated as verified production',
  !missingEnvironment.grantsAccess && missingEnvironment.ignored[0].reason === 'environment_unverified'
);

/* Another user's records are never counted ------------------------------- */
const foreign = resolve([rec({ userId: 'someone_else' })]);
check('another user\'s subscription is ignored', !foreign.grantsAccess && foreign.ignored[0].reason === 'user_mismatch');

const passed = results.filter((result) => result.pass).length;
const failed = results.length - passed;

for (const result of results) {
  console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.name}`);
}
console.log(`\n${passed} passed, ${failed} failed`);

if (failed > 0) process.exitCode = 1;