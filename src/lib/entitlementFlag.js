/**
 * The server-side entitlement resolver is built and tested but must not drive
 * access until the existing UserSubscription records have been reconciled and
 * migrated. Until then the hook keeps reading the subscription record.
 *
 * Flip this to true only once that migration has been approved and applied.
 */
export const UNIFIED_ENTITLEMENT_ENABLED = false;