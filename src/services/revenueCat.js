import { getNativePlatform } from '@/lib/platform';

/**
 * Native subscription service.
 *
 * The store SDK is reached through the Capacitor runtime bridge that a native
 * build injects, so this module carries no build-time dependency on a Capacitor
 * or RevenueCat package: the web bundle compiles and runs untouched, and every
 * call below simply reports the store as unavailable when no bridge is present.
 *
 * Three rules hold throughout:
 *  - every operation is tied to one authenticated account, and a session change
 *    invalidates any operation that was already in flight;
 *  - one store transaction at a time, and never during account deletion;
 *  - nothing here decides access. It reports what the store said; the server
 *    entitlement resolver is the only authority on entitlement.
 */

export const isRevenueCatEnabled = () =>
    import.meta.env.VITE_REVENUECAT_ENABLED === 'true';

export const isNativeSubscriptionPlatform = () =>
    getNativePlatform() !== null;

export const getRevenueCatApiKey = () => {
    if (!isRevenueCatEnabled() || !isNativeSubscriptionPlatform()) {
        return null;
    }

    const platform = getNativePlatform();

    if (platform === 'ios') {
        const key = import.meta.env.VITE_REVENUECAT_IOS_API_KEY;
        return key?.startsWith('appl_') ? key : null;
    }

    if (platform === 'android') {
        const key = import.meta.env.VITE_REVENUECAT_ANDROID_API_KEY;
        return key?.startsWith('goog_') ? key : null;
    }

    return null;
};

export const isRevenueCatAvailable = () =>
    Boolean(getRevenueCatApiKey());

const getPurchasesPlugin = () => {
    if (typeof window === 'undefined') return null;
    const plugin = window.Capacitor?.Plugins?.Purchases;
    return plugin && typeof plugin === 'object' ? plugin : null;
};

/** Whether the native store bridge is present at all, independent of config. */
export const isRevenueCatSdkAvailable = () =>
    getPurchasesPlugin() !== null;

const requirePurchases = () => {
    const purchases = getPurchasesPlugin();

    if (!purchases) {
        throw new Error('RevenueCat SDK is unavailable');
    }

    return purchases;
};

let operationQueue = Promise.resolve();

const enqueueRevenueCatOperation = (task) => {
    const operation = operationQueue.then(task);
    operationQueue = operation.catch(() => {});
    return operation;
};

export const initializeRevenueCat = (userId) => {
    const session = getRevenueCatSession();

    const initialize = async () => {
        if (!isRevenueCatAvailable()) {
            return false;
        }

        if (
            typeof userId !== 'string' ||
            !userId.trim() ||
            userId.startsWith('$RCAnonymousID:')
        ) {
            throw new Error('Authenticated user ID required');
        }

        assertRevenueCatSession(session);

        if (session.userId !== userId) {
            throw new Error('Authenticated user identity mismatch');
        }

        const Purchases = requirePurchases();

        assertRevenueCatSession(session);

        const { isConfigured } = await Purchases.isConfigured();

        assertRevenueCatSession(session);

        if (!isConfigured) {
            await Purchases.configure({
                apiKey: getRevenueCatApiKey(),
                appUserID: userId
            });
        } else {
            const { appUserID } = await Purchases.getAppUserID();

            assertRevenueCatSession(session);

            if (appUserID !== userId) {
                await Purchases.logIn({
                    appUserID: userId
                });
            }
        }

        const { appUserID } = await Purchases.getAppUserID();

        if (appUserID !== userId) {
            throw new Error('RevenueCat customer identity mismatch');
        }

        assertRevenueCatSession(session);

        return true;
    };

    return enqueueRevenueCatOperation(initialize);
};

let authenticatedUserId = null;
let sessionGeneration = 0;

export const setRevenueCatSession = (userId) => {
    if (
        typeof userId !== 'string' ||
        !userId.trim() ||
        userId.startsWith('$RCAnonymousID:')
    ) {
        throw new Error('Valid authenticated user ID required');
    }

    if (authenticatedUserId !== userId) {
        sessionGeneration += 1;
        authenticatedUserId = userId;
    }

    return sessionGeneration;
};

export const clearRevenueCatSession = () => {
    sessionGeneration += 1;
    authenticatedUserId = null;
};

export const getRevenueCatSession = () => ({
    userId: authenticatedUserId,
    generation: sessionGeneration
});

export const assertRevenueCatSession = (session) => {
    if (
        !session?.userId ||
        session.userId !== authenticatedUserId ||
        session.generation !== sessionGeneration
    ) {
        throw new Error('RevenueCat session is no longer valid');
    }
};

export const retryRevenueCatInitialization = async () => {
    if (!isRevenueCatAvailable()) {
        return false;
    }

    const session = getRevenueCatSession();
    assertRevenueCatSession(session);

    const initialized = await initializeRevenueCat(session.userId);

    assertRevenueCatSession(session);

    return initialized;
};

const runRevenueCatOperation = (task) => {
    const session = getRevenueCatSession();

    return enqueueRevenueCatOperation(async () => {
        if (!isRevenueCatAvailable()) {
            throw new Error('RevenueCat is unavailable');
        }

        assertRevenueCatSession(session);

        const Purchases = requirePurchases();

        assertRevenueCatSession(session);

        const { isConfigured } = await Purchases.isConfigured();

        assertRevenueCatSession(session);

        if (!isConfigured) {
            throw new Error('RevenueCat is not initialized');
        }

        const { appUserID } = await Purchases.getAppUserID();

        assertRevenueCatSession(session);

        if (appUserID !== session.userId) {
            throw new Error('RevenueCat customer identity mismatch');
        }

        const result = await task(Purchases, session);

        assertRevenueCatSession(session);

        const identity = await Purchases.getAppUserID();

        assertRevenueCatSession(session);

        if (identity.appUserID !== session.userId) {
            throw new Error('RevenueCat customer identity changed');
        }

        return result;
    });
};

export const getRevenueCatOfferings = () =>
    runRevenueCatOperation(async (Purchases) => {
        return await Purchases.getOfferings();
    });

export const getRevenueCatCustomerInfo = () =>
    runRevenueCatOperation(async (Purchases) => {
        const { customerInfo } = await Purchases.getCustomerInfo();
        return customerInfo;
    });

let transactionInProgress = false;
let accountDeletionInProgress = false;

export const beginRevenueCatAccountDeletion = () => {
    if (transactionInProgress || accountDeletionInProgress) {
        return false;
    }

    accountDeletionInProgress = true;
    return true;
};

export const endRevenueCatAccountDeletion = () => {
    accountDeletionInProgress = false;
};

export const isRevenueCatTransactionInProgress = () =>
    transactionInProgress;

const runRevenueCatTransaction = async (task) => {
    if (accountDeletionInProgress) {
        throw new Error('Account deletion is in progress');
    }

    if (transactionInProgress) {
        throw new Error('A subscription transaction is already in progress');
    }

    transactionInProgress = true;

    try {
        return await runRevenueCatOperation(task);
    } finally {
        transactionInProgress = false;
    }
};

const instructorProPackageIds = new Set([
    '$rc_monthly',
    '$rc_annual'
]);

const allowedProductsForPlatform = () => {
    // Google Play stays closed until its products exist, so only the App Store
    // identifiers are ever accepted.
    if (getNativePlatform() !== 'ios') return {};

    return {
        '$rc_monthly': 'com.tacholator.app.instructorpro.monthly',
        '$rc_annual': 'com.tacholator.app.instructorpro.yearly'
    };
};

/** Thrown when the backend refuses a purchase. Carries the verdict for the UI. */
export class PurchaseBlockedError extends Error {
    constructor(verdict) {
        super(verdict?.message || 'This purchase is not available right now.');
        this.name = 'PurchaseBlockedError';
        this.verdict = verdict || null;
    }
}

/**
 * Starts one Instructor Pro purchase.
 *
 * `preflight` runs inside the transaction lock, after the package and its store
 * product have been verified and immediately before the store is invoked. It is
 * where the caller performs its fresh backend eligibility check, so a purchase
 * can never start from a cached verdict and two purchases can never overlap.
 */
export const purchaseInstructorPro = async (packageId, { preflight } = {}) => {
    if (!instructorProPackageIds.has(packageId)) {
        throw new Error('Invalid Instructor Pro package');
    }

    return runRevenueCatTransaction(async (Purchases, session) => {
        const offerings = await Purchases.getOfferings();

        assertRevenueCatSession(session);

        const offering = offerings.all?.default;

        if (!offering) {
            throw new Error('Instructor Pro offering is unavailable');
        }

        const selectedPackage = offering.availablePackages.find(
            (item) => item.identifier === packageId
        );

        if (!selectedPackage) {
            throw new Error('Selected subscription package is unavailable');
        }

        const allowedProducts = allowedProductsForPlatform();

        if (
            !allowedProducts[packageId] ||
            selectedPackage.product?.identifier !== allowedProducts[packageId]
        ) {
            throw new Error('Subscription product verification failed');
        }

        const { appUserID } = await Purchases.getAppUserID();

        assertRevenueCatSession(session);

        if (appUserID !== session.userId) {
            throw new Error('RevenueCat customer identity mismatch');
        }

        if (typeof preflight === 'function') {
            await preflight({ session, productId: selectedPackage.product.identifier });

            assertRevenueCatSession(session);
        }

        return await Purchases.purchasePackage({
            aPackage: selectedPackage
        });
    });
};

export const restoreRevenueCatPurchases = async () => {
    return runRevenueCatTransaction(async (Purchases, session) => {
        assertRevenueCatSession(session);

        const { customerInfo } = await Purchases.restorePurchases();

        assertRevenueCatSession(session);

        return customerInfo;
    });
};

export const classifyRevenueCatError = (error) => {
    const code = String(error?.code ?? '');

    switch (code) {
        case '1':
            return {
                type: 'cancelled',
                message: null
            };

        case '20':
            return {
                type: 'pending',
                message: 'Your payment is pending confirmation. Your subscription will become available once verified.'
            };

        case '10':
        case '32':
        case '35':
            return {
                type: 'network',
                message: 'We could not confirm the transaction. Please check your connection and subscription status before trying again.'
            };

        case '5':
            return {
                type: 'unavailable',
                message: 'This subscription is currently unavailable. Please try again later.'
            };

        case '6':
            return {
                type: 'already_purchased',
                message: 'You already own this subscription. Please check your subscription status or restore purchases.'
            };

        case '7':
        case '13':
        case '40':
            return {
                type: 'account_conflict',
                message: 'This purchase is associated with another account. Please sign in to your original Tacholator account or contact support.'
            };

        case '15':
            return {
                type: 'busy',
                message: 'A subscription operation is already in progress. Please wait.'
            };

        case '3':
        case '19':
            return {
                type: 'not_allowed',
                message: 'Purchases are not permitted. Please check your device and store account settings.'
            };

        case '11':
        case '14':
        case '17':
        case '23':
        case '24':
        case '37':
            return {
                type: 'configuration',
                message: 'The subscription service is currently unavailable. Please contact support if the problem persists.'
            };

        default:
            return {
                type: 'unknown',
                message: 'We could not confirm your subscription operation. Please check your subscription status before trying again.'
            };
    }
};