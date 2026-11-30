import moment from 'moment';

const DATE_FORMAT = 'D MMM YYYY';

// Single source of truth for how an admin subscription summary is labelled and
// interpreted. The instructor card and the instructor detail panel both read
// from this module so the two views cannot disagree.
const STATUS_META = {
  active: { label: 'Active', badgeClass: 'bg-emerald-100 text-emerald-700' },
  trialing: { label: 'Free Trial', badgeClass: 'bg-[#F7B602]/20 text-[#071739]' },
  past_due: { label: 'Past Due', badgeClass: 'bg-orange-100 text-orange-700' },
  grace: { label: 'Grace Period', badgeClass: 'bg-orange-100 text-orange-700' },
  cancelled: { label: 'Cancelled', badgeClass: 'bg-slate-100 text-slate-600' },
  expired: { label: 'Expired', badgeClass: 'bg-red-100 text-red-700' },
  none: { label: 'No Plan', badgeClass: 'bg-slate-100 text-slate-500' },
  unavailable: { label: 'Unavailable', badgeClass: 'bg-amber-100 text-amber-700' },
};

// Statuses where the next period is genuinely expected to start.
const RENEWABLE_STATUSES = ['active', 'past_due'];
// Statuses where the period end is the end of access, not a renewal date.
const ACCESS_LIMITED_STATUSES = ['cancelled', 'expired', 'grace'];

export function formatSubscriptionDate(value) {
  if (!value) return null;
  const date = moment(value);
  return date.isValid() ? date.format(DATE_FORMAT) : null;
}

function addBillingPeriod(startAt, billingPeriod) {
  const start = moment(startAt);
  if (!start.isValid()) return null;
  const end = start.clone().add(1, billingPeriod === 'yearly' ? 'year' : 'month');
  return end.isValid() ? end.toISOString() : null;
}

/**
 * Derives everything the admin UI may display about one subscription.
 * `unavailable` is for a failed retrieval: that is never "No Plan".
 */
export function getSubscriptionDisplay(subscription, { unavailable = false } = {}) {
  if (unavailable) {
    return {
      ...STATUS_META.unavailable,
      status: 'unavailable',
      billingPeriod: null,
      billingPeriodLabel: null,
      trialEndsAt: null,
      renewsAt: null,
      accessEndsAt: null,
      accessEnded: false,
      periodStartAt: null,
      periodEndAt: null,
      cancelAtPeriodEnd: false,
    };
  }

  const status = subscription?.status || 'none';
  const billingPeriod = subscription?.billingPeriod || null;
  const cancelAtPeriodEnd = subscription?.cancelAtPeriodEnd === true;

  const display = {
    ...(STATUS_META[status] || STATUS_META.none),
    status,
    billingPeriod,
    billingPeriodLabel: billingPeriod
      ? billingPeriod.charAt(0).toUpperCase() + billingPeriod.slice(1)
      : null,
    trialEndsAt: status === 'trialing' ? subscription.trialEndAt || null : null,
    renewsAt: null,
    accessEndsAt: null,
    accessEnded: false,
    periodStartAt: null,
    periodEndAt: null,
    cancelAtPeriodEnd,
  };

  if (!subscription || status === 'none') return display;

  // A trial's paid period starts when the trial ends, so derive it when the
  // record carries no explicit period.
  let periodStartAt = subscription.currentPeriodStartAt || null;
  let periodEndAt = subscription.currentPeriodEndAt || null;
  if (status === 'trialing' && subscription.trialEndAt) {
    periodStartAt = subscription.trialEndAt;
    periodEndAt = addBillingPeriod(subscription.trialEndAt, billingPeriod);
  }

  const renewing = !cancelAtPeriodEnd && RENEWABLE_STATUSES.includes(status);
  const accessLimited = cancelAtPeriodEnd || ACCESS_LIMITED_STATUSES.includes(status);
  const periodEnd = periodEndAt ? moment(periodEndAt) : null;

  return {
    ...display,
    periodStartAt,
    periodEndAt,
    // Only a subscription that will actually renew gets a renewal date.
    renewsAt: renewing ? periodEndAt : null,
    // Cancelled, expired, grace and period-end cancellations show an access end.
    accessEndsAt: accessLimited ? periodEndAt : null,
    accessEnded:
      accessLimited && !!periodEnd && periodEnd.isValid() && periodEnd.isBefore(moment()),
  };
}