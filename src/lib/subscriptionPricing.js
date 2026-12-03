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

function currencyCode(currency) {
  return typeof currency === 'string' && currency.trim()
    ? currency.trim().toUpperCase()
    : 'GBP';
}

/** Provider-neutral money formatting. Returns null rather than guessing. */
export function formatMoney(amount, currency, locale = 'en-GB') {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode(currency)
    }).format(amount);
  } catch {
    return null;
  }
}

/**
 * The annual saving, derived only from two verified prices quoted in one
 * currency by one provider.
 *
 * Returns null whenever the comparison would be guesswork: a missing amount, a
 * non-positive amount, or an annual price that is not actually cheaper. Callers
 * then show the plain price with no savings claim, so a "Best Value" badge or a
 * strikethrough is never displayed without a real saving behind it.
 */
export function deriveAnnualSavings(monthlyAmount, annualAmount, currency, locale = 'en-GB') {
  if (typeof monthlyAmount !== 'number' || !Number.isFinite(monthlyAmount)) return null;
  if (typeof annualAmount !== 'number' || !Number.isFinite(annualAmount)) return null;
  if (monthlyAmount <= 0 || annualAmount <= 0) return null;

  const monthlyAnnualEquivalent = monthlyAmount * 12;
  const saving = monthlyAnnualEquivalent - annualAmount;
  if (!(saving > 0)) return null;

  const savingPercent = Math.round((saving / monthlyAnnualEquivalent) * 100);
  if (!Number.isFinite(savingPercent) || savingPercent <= 0) return null;

  const code = currencyCode(currency);
  const monthlyAnnualEquivalentLabel = formatMoney(monthlyAnnualEquivalent, code, locale);
  const annualLabel = formatMoney(annualAmount, code, locale);
  const savingLabel = formatMoney(saving, code, locale);
  const effectiveMonthlyLabel = formatMoney(annualAmount / 12, code, locale);

  if (!monthlyAnnualEquivalentLabel || !annualLabel || !savingLabel || !effectiveMonthlyLabel) {
    return null;
  }

  return {
    currency: code,
    monthlyAnnualEquivalent,
    monthlyAnnualEquivalentLabel,
    annualAmount,
    annualLabel,
    saving,
    savingLabel,
    savingPercent,
    effectiveMonthly: annualAmount / 12,
    effectiveMonthlyLabel
  };
}