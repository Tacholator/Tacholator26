/**
 * Purchasing stays closed unless both plan amounts came back verified from the
 * payment provider. An unverified or missing price is never shown as the
 * amount payable.
 */
export function hasVerifiedPricing(pricing) {
  return (
    typeof pricing?.monthly?.amount === 'number' &&
    typeof pricing?.yearly?.amount === 'number' &&
    !!pricing.monthly.label &&
    !!pricing.yearly.label
  );
}