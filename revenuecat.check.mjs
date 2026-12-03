import { Buffer } from 'node:buffer';
import * as esbuild from 'esbuild';

const UID = '69291dfc8ba784c871dcff5e';
const UID2 = '6a0b844e31f56258c2f7ca6b';
const MONTHLY = 'com.tacholator.app.instructorpro.monthly';
const ANNUAL = 'com.tacholator.app.instructorpro.yearly';

const results = [];
const check = (label, ok, detail = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'} | ${label}${ok ? '' : ' | ' + detail}`);

const rejectOf = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
};

/* ---- the official packages are stubbed so the real service code runs ---- */
globalThis.__Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'ios'
};

const stubs = {
  name: 'stubs',
  setup(build) {
    build.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: 'cap', namespace: 'stubs' }));
    build.onResolve({ filter: /^@revenuecat\/purchases-capacitor$/ }, () => ({ path: 'rc', namespace: 'stubs' }));
    build.onLoad({ filter: /.*/, namespace: 'stubs' }, (args) => {
      if (args.path === 'cap') {
        return {
          loader: 'js',
          contents: `export const Capacitor = {
            isNativePlatform: (...a) => globalThis.__Capacitor.isNativePlatform(...a),
            getPlatform: (...a) => globalThis.__Capacitor.getPlatform(...a)
          };`
        };
      }
      return {
        loader: 'js',
        contents: `export const Purchases = new Proxy({}, {
          get: (_t, key) => (...a) => globalThis.__Purchases[key](...a)
        });`
      };
    });
  }
};

globalThis.__Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'ios'
};

const bundled = await esbuild.build({
  entryPoints: ['src/services/revenueCat.js'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  plugins: [stubs],
  logLevel: 'silent',
  define: {
    'import.meta.env': JSON.stringify({
      VITE_REVENUECAT_ENABLED: 'true',
      VITE_REVENUECAT_IOS_API_KEY: 'appl_test'
    })
  }
});

const mod = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

function makeStore() {
  const state = {
    configured: true,
    appUserID: UID,
    log: [],
    delayOfferings: 0,
    changeIdentityOnPurchase: null,
    packages: [
      { identifier: '$rc_monthly', product: { identifier: MONTHLY } },
      { identifier: '$rc_annual', product: { identifier: ANNUAL } }
    ]
  };

  const Purchases = {
    isConfigured: async () => ({ isConfigured: state.configured }),
    configure: async ({ appUserID }) => {
      state.log.push('configure');
      state.configured = true;
      state.appUserID = appUserID;
    },
    getAppUserID: async () => ({ appUserID: state.appUserID }),
    logIn: async ({ appUserID }) => {
      state.log.push('logIn');
      state.appUserID = appUserID;
      return {};
    },
    getOfferings: async () => {
      state.log.push('getOfferings');
      if (state.delayOfferings) {
        await new Promise((r) => setTimeout(r, state.delayOfferings));
      }
      return { all: { default: { availablePackages: state.packages } } };
    },
    purchasePackage: async () => {
      state.log.push('purchasePackage');
      if (state.changeIdentityOnPurchase) {
        state.appUserID = state.changeIdentityOnPurchase;
      }
      return { customerInfo: { entitlements: { active: { instructor_pro: {} } } } };
    },
    restorePurchases: async () => {
      state.log.push('restorePurchases');
      return { customerInfo: { entitlements: { active: {} } } };
    },
    getCustomerInfo: async () => {
      state.log.push('getCustomerInfo');
      return { customerInfo: {} };
    }
  };

  const handle = { state, Purchases };
  for (const key of Object.keys(state)) {
    Object.defineProperty(handle, key, {
      get: () => state[key],
      set: (v) => { state[key] = v; }
    });
  }
  return handle;
}

let store = null;
const use = () => {
  store = makeStore();
  globalThis.__Purchases = store.Purchases;
  return store;
};

/* 1. export surface */
const required = [
  'isRevenueCatEnabled', 'isNativeSubscriptionPlatform', 'getRevenueCatApiKey',
  'isRevenueCatAvailable', 'initializeRevenueCat', 'setRevenueCatSession',
  'clearRevenueCatSession', 'getRevenueCatSession', 'assertRevenueCatSession',
  'retryRevenueCatInitialization', 'getRevenueCatOfferings', 'getRevenueCatCustomerInfo',
  'beginRevenueCatAccountDeletion', 'endRevenueCatAccountDeletion',
  'isRevenueCatTransactionInProgress', 'PurchaseBlockedError',
  'purchaseInstructorPro', 'restoreRevenueCatPurchases', 'classifyRevenueCatError'
];
const missing = required.filter((k) => mod[k] === undefined);
check('every export the app imports still exists', missing.length === 0, missing.join(', '));
check('availability follows the official key + native platform',
  mod.isRevenueCatEnabled() === true && mod.isRevenueCatAvailable() === true);
check('the web build is never offered a store',
  (() => {
    globalThis.__Capacitor.isNativePlatform = () => false;
    const off = mod.isRevenueCatAvailable() === false;
    globalThis.__Capacitor.isNativePlatform = () => true;
    return off;
  })());

mod.setRevenueCatSession(UID);

let s = use();
s.configured = false;
s.appUserID = null;
const initialized = await mod.initializeRevenueCat(UID);
check('initialize configures the SDK for the authenticated user',
  initialized === true && s.appUserID === UID && s.log.includes('configure'));

s = use();
s.appUserID = 'someone-else';
await mod.initializeRevenueCat(UID);
check('initialize logs a mismatched customer in to the authenticated user',
  s.log.includes('logIn') && s.appUserID === UID);

s = use();
const anonymous = await rejectOf(() => mod.initializeRevenueCat('$RCAnonymousID:abc'));
check('anonymous identities are refused',
  anonymous?.message === 'Authenticated user ID required', anonymous?.message);

s = use();
s.delayOfferings = 60;
const inflight = mod.getRevenueCatOfferings();
mod.setRevenueCatSession(UID2);
const stale = await rejectOf(() => inflight);
mod.setRevenueCatSession(UID);
check('session generation aborts an in-flight operation',
  stale?.message === 'RevenueCat session is no longer valid', stale?.message);

s = use();
s.delayOfferings = 40;
const firstTx = mod.purchaseInstructorPro('$rc_monthly', { preflight: async () => {} });
const locked = await rejectOf(() =>
  mod.purchaseInstructorPro('$rc_annual', { preflight: async () => {} })
);
await firstTx.catch(() => {});
check('one transaction at a time',
  locked?.message === 'A subscription transaction is already in progress', locked?.message);
check('the lock releases afterwards', mod.isRevenueCatTransactionInProgress() === false);

s = use();
const began = mod.beginRevenueCatAccountDeletion();
const again = mod.beginRevenueCatAccountDeletion();
const duringDeletion = await rejectOf(() => mod.purchaseInstructorPro('$rc_monthly', { preflight: async () => {} }));
mod.endRevenueCatAccountDeletion();
check('the deletion guard blocks purchases and cannot be entered twice',
  began === true && again === false &&
  duringDeletion?.message === 'Account deletion is in progress', duringDeletion?.message);

s = use();
s.packages[0].product.identifier = 'test_store_monthly';
const badProduct = await rejectOf(() => mod.purchaseInstructorPro('$rc_monthly', { preflight: async () => {} }));
check('an unrecognised store product is refused',
  badProduct?.message === 'Subscription product verification failed' && !s.log.includes('purchasePackage'));

s = use();
const verdict = {
  eligible: false,
  reason: 'existing_subscription',
  action: 'manage_subscription',
  target: 'native',
  message: 'You already have an Instructor Pro subscription.'
};
let afterProductChecks = false;
let beforeStore = false;
const blocked = await rejectOf(() =>
  mod.purchaseInstructorPro('$rc_monthly', {
    preflight: async () => {
      afterProductChecks = s.log.includes('getOfferings');
      beforeStore = !s.log.includes('purchasePackage');
      throw new mod.PurchaseBlockedError(verdict);
    }
  })
);
check('eligibility is checked inside the lock, after product checks, before the store',
  afterProductChecks && beforeStore);
check('a blocked verdict never reaches the store',
  blocked instanceof mod.PurchaseBlockedError &&
  blocked.verdict === verdict &&
  !s.log.includes('purchasePackage'));

s = use();
const purchased = await mod.purchaseInstructorPro('$rc_annual', { preflight: async () => {} });
check('a purchase returns the store result only',
  !!purchased?.customerInfo && s.log.filter((l) => l === 'purchasePackage').length === 1);

s = use();
s.changeIdentityOnPurchase = UID2;
const switched = await rejectOf(() => mod.purchaseInstructorPro('$rc_monthly', { preflight: async () => {} }));
check('an identity change during the transaction is caught',
  switched?.message === 'RevenueCat customer identity changed', switched?.message);

const cancelled = mod.classifyRevenueCatError({ code: '1' });
const pending = mod.classifyRevenueCatError({ code: '20' });
const conflict = mod.classifyRevenueCatError({ code: '7' });
const busy = mod.classifyRevenueCatError({ code: '15' });
const config = mod.classifyRevenueCatError({ code: '23' });
const unknown = mod.classifyRevenueCatError({});
check('cancelled purchases stay silent', cancelled.type === 'cancelled' && cancelled.message === null);
check('pending, conflict, busy, configuration and unknown are classified',
  pending.type === 'pending' && conflict.type === 'account_conflict' &&
  busy.type === 'busy' && config.type === 'configuration' && unknown.type === 'unknown');

s = use();
const restored = await mod.restoreRevenueCatPurchases();
check('restoration returns customer info without a purchase',
  !!restored && s.log.includes('restorePurchases') && !s.log.includes('purchasePackage'));

s = use();
s.configured = false;
const notReady = await rejectOf(() => mod.getRevenueCatOfferings());
check('an unconfigured SDK reports cleanly',
  notReady?.message === 'RevenueCat is not initialized', notReady?.message);

let realBundle = 'OK';
try {
  await esbuild.build({
    entryPoints: ['src/components/subscriptions/NativeInstructorSubscription.jsx'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.js': 'jsx' },
    logLevel: 'silent',
    define: { 'import.meta.env': '{}' }
  });
} catch (e) {
  realBundle = 'FAIL :: ' + String(e.message).split('\n').slice(0, 3).join(' | ');
}
check('the app bundles against the installed official packages', realBundle === 'OK', realBundle);

const failures = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
if (failures.length) process.exitCode = 1;