import React, { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { createPageUrl } from '@/utils';
import { hasVerifiedPricing, formatMoney, deriveAnnualSavings } from '@/lib/subscriptionPricing';
import { useInstructorSubscription } from '@/hooks/useInstructorSubscription';
import SavingsBreakdown from '@/components/subscriptions/SavingsBreakdown';
import SubscriptionStatusCard from '@/components/subscriptions/SubscriptionStatusCard';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle
} from '@/components/ui/alert-dialog';
import {
  CheckCircle, Zap, Shield, Calendar, CreditCard, Loader2, Star,
  AlertTriangle, RefreshCw, ExternalLink
} from 'lucide-react';

const PLAN_META = [
  { id: 'monthly', name: 'Monthly', period: '/month', priceNote: 'Billed monthly', badge: null },
  { id: 'yearly', name: 'Annual', period: '/year', priceNote: 'Billed annually', badge: 'Best Value' }
];

const FEATURES = [
  'Unlimited pupils',
  'Advanced calendar & availability',
  'Automated booking & approvals',
  'Payment management & invoicing',
  'Coursework & homework tools',
  'Progress tracking & reports',
  'Messaging with pupils',
  'Priority support'
];

const STORE_MANAGEMENT_URL = {
  apple: 'https://apps.apple.com/account/subscriptions',
  google: 'https://play.google.com/store/account/subscriptions'
};

const PROVIDER_LABEL = {
  stripe: 'Stripe',
  apple: 'Apple App Store',
  google: 'Google Play'
};

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

export default function WebInstructorSubscription() {
  const navigate = useNavigate();
  const [subscribing, setSubscribing] = useState(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [showUpgradeDialog, setShowUpgradeDialog] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [confirming, setConfirming] = useState(
    new URLSearchParams(window.location.search).get('subscribed') === 'true'
  );

  const { data: user } = useQuery({
    queryKey: ['currentUser'],
    queryFn: () => base44.auth.me(),
    retry: false
  });

  // The single source of subscription state, shared with the native screen.
  // The server verdict is requested for display so a returning checkout can be
  // confirmed against it, while access still follows the unified flag.
  const {
    phase,
    hasValidSub: hookHasValidSub,
    hasVerifiedAccess,
    isLoading: isSubLoading,
    isUnavailable,
    provider,
    billingPeriod,
    endsAt,
    cancellationScheduled,
    subscription,
    refetch: refetchSubscription
  } = useInstructorSubscription(user?.id, { includeEntitlement: true });

  const hasValidSub = hookHasValidSub || hasVerifiedAccess;

  // Amounts actually configured on the Stripe prices, so the offer shown before
  // payment matches what will be charged.
  const { data: pricing, isLoading: isPricingLoading } = useQuery({
    queryKey: ['instructorPlanPricing'],
    queryFn: async () => (await base44.functions.invoke('getInstructorPlanPricing', {})).data,
    enabled: !!user?.id,
    staleTime: 10 * 60 * 1000,
    retry: false
  });

  // Whether a purchase may be offered at all, decided by the backend from the
  // instructor's verified subscription history.
  const {
    data: eligibility,
    isLoading: isEligibilityLoading,
    isError: isEligibilityError,
    refetch: refetchEligibility
  } = useQuery({
    queryKey: ['instructorPurchaseEligibility', user?.id, 'stripe'],
    queryFn: async () => (
      await base44.functions.invoke('getInstructorPurchaseEligibility', { target: 'stripe' })
    ).data,
    enabled: !!user?.id && !hasValidSub,
    staleTime: 60 * 1000,
    retry: false
  });

  const pricingReady = hasVerifiedPricing(pricing);
  const pricingPending = isPricingLoading;
  const priceCurrency = (pricing?.monthly?.currency || 'gbp').toUpperCase();
  const monthlyLabel = pricingReady ? pricing.monthly.label : null;
  const yearlyLabel = pricingReady ? pricing.yearly.label : null;
  const monthlyAmount = pricingReady ? pricing.monthly.amount : 0;
  const yearlyAmount = pricingReady ? pricing.yearly.amount : 0;

  const money = (pence) => formatMoney(pence / 100, priceCurrency) ?? '—';

  // Only two verified prices in one currency may be compared.
  const savings = pricingReady
    ? deriveAnnualSavings(monthlyAmount / 100, yearlyAmount / 100, priceCurrency)
    : null;

  const eligibilityKnown = !!eligibility && !isEligibilityError;
  const purchaseBlocked = eligibilityKnown && eligibility.eligible !== true;
  const canPurchase = eligibilityKnown && eligibility.eligible === true;

  const plans = PLAN_META.map((plan) => ({
    ...plan,
    price: pricingReady ? (plan.id === 'monthly' ? monthlyLabel : yearlyLabel) : '—',
    monthlyEquivalent: !pricingReady
      ? (pricingPending ? 'Checking price…' : 'Price unavailable')
      : plan.id === 'monthly'
        ? `${money(monthlyAmount * 12)}/year`
        : null
  }));

  // Returning from Stripe only starts a check. Access is never read from the URL.
  useEffect(() => {
    if (!confirming) return;
    if (!hasVerifiedAccess) return;
    setConfirming(false);
    setSuccessMessage('Welcome! Your subscription is active. You can explore all features now.');
    window.history.replaceState({}, '', '/InstructorSubscription');
  }, [confirming, hasVerifiedAccess]);

  // While confirming, keep asking the server; the URL alone proves nothing.
  useEffect(() => {
    if (!confirming) return undefined;
    refetchSubscription();
    const timer = setInterval(() => refetchSubscription(), 3000);
    return () => clearInterval(timer);
  }, [confirming, refetchSubscription]);

  // Don't leave the instructor stuck on the confirming screen if the webhook is delayed
  useEffect(() => {
    if (!confirming) return undefined;
    const timer = setTimeout(() => {
      setConfirming(false);
      setErrorMessage('We could not confirm your subscription yet. If you completed payment, refresh in a moment, otherwise try again.');
    }, 20000);
    return () => clearTimeout(timer);
  }, [confirming]);

  const handleStartTrial = async (billingPeriod) => {
    if (!pricingReady) {
      setErrorMessage('Pricing could not be verified, so checkout is closed. Please try again in a moment.');
      return;
    }

    setErrorMessage('');
    setSubscribing(billingPeriod);

    try {
      // The backend is the final purchase authority, and only it can say whether
      // an outstanding checkout may be resumed for this plan.
      const check = await base44.functions.invoke('getInstructorPurchaseEligibility', {
        target: 'stripe',
        billingPeriod
      });
      const verdict = check?.data ?? null;

      if (verdict?.action === 'resume_checkout' && verdict?.resumeCheckout?.url) {
        window.location.href = verdict.resumeCheckout.url;
        return;
      }

      if (!verdict || verdict.eligible !== true) {
        setErrorMessage(verdict?.message || 'Checkout is not available for this account right now.');
        await refetchEligibility();
        return;
      }

      const res = await base44.functions.invoke('createInstructorSubscription', { billingPeriod });

      if (res.data?.url) {
        window.location.href = res.data.url;
        return;
      }

      setErrorMessage(res.data?.error || 'Checkout could not be started. Please try again.');
    } catch (err) {
      setErrorMessage(err?.response?.data?.error || 'Checkout could not be started. Please try again.');
    } finally {
      setSubscribing(null);
    }
  };

  const handleResumeCheckout = async () => {
    setErrorMessage('');
    setSubscribing('resume');

    try {
      for (const period of ['monthly', 'yearly']) {
        const check = await base44.functions.invoke('getInstructorPurchaseEligibility', {
          target: 'stripe',
          billingPeriod: period
        });
        const verdict = check?.data ?? null;

        if (verdict?.action === 'resume_checkout' && verdict?.resumeCheckout?.url) {
          window.location.href = verdict.resumeCheckout.url;
          return;
        }
      }

      setErrorMessage('We could not resume that checkout. Please try again in a moment.');
    } catch (err) {
      setErrorMessage(err?.response?.data?.error || 'We could not resume that checkout.');
    } finally {
      setSubscribing(null);
    }
  };

  const handleUpgrade = async () => {
    setErrorMessage('');
    setUpgrading(true);
    try {
      const res = await base44.functions.invoke('upgradeInstructorSubscription', {});
      if (res.data?.success) {
        await refetchSubscription();
        setSuccessMessage(`You have been upgraded to the Annual plan${yearlyLabel ? ` (${yearlyLabel}/year)` : ''}.`);
      } else {
        setErrorMessage(res.data?.error || 'The upgrade could not be completed.');
      }
    } catch (err) {
      setErrorMessage(err?.response?.data?.error || 'The upgrade could not be completed.');
    } finally {
      setUpgrading(false);
      setShowUpgradeDialog(false);
    }
  };

  const handleCancel = async () => {
    setErrorMessage('');
    setCancelling(true);
    try {
      const res = await base44.functions.invoke('cancelInstructorSubscription', {});
      if (res.data?.success) {
        await refetchSubscription();
      } else {
        setErrorMessage(res.data?.error || 'The subscription could not be cancelled.');
      }
    } catch (err) {
      setErrorMessage(err?.response?.data?.error || 'The subscription could not be cancelled.');
    } finally {
      setCancelling(false);
      setShowCancelDialog(false);
    }
  };

  const handleManagePayment = async () => {
    setErrorMessage('');
    setOpeningPortal(true);
    try {
      const res = await base44.functions.invoke('createStripeCustomerPortalSession', {});
      if (res.data?.url) {
        window.location.href = res.data.url;
        return;
      }
      setErrorMessage(res.data?.error || 'The billing portal could not be opened.');
    } catch (err) {
      setErrorMessage(err?.response?.data?.error || 'The billing portal could not be opened.');
    } finally {
      setOpeningPortal(false);
    }
  };

  const isTrialing = phase === 'trial';
  const isActive = phase === 'active' || phase === 'cancelling';
  const isPastDue = phase === 'billing_issue';
  const isMonthly = (billingPeriod ?? subscription?.billingPeriod) === 'monthly';
  const canUpgrade = (isActive || isTrialing) && isMonthly && pricingReady && !purchaseBlocked;
  const hadSubscription = !!subscription && (subscription.status !== 'none' || !!subscription.stripeSubscriptionId);
  const nextBillingDate = formatDate(endsAt ?? subscription?.currentPeriodEndAt);
  const showStatusCard = ['active', 'trial', 'cancelling', 'grace', 'billing_issue', 'expired'].includes(phase);

  // Only Stripe subscriptions may be managed here. Apple and Google are handled
  // in their own stores, and are never sent to the Stripe billing portal.
  const verifiedProvider = provider ?? subscription?.provider ?? (subscription ? 'stripe' : null);
  const stripeManaged = !verifiedProvider || verifiedProvider === 'stripe';
  const storeManagementUrl = STORE_MANAGEMENT_URL[verifiedProvider] ?? null;

  if (isSubLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[#F7B602]" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="max-w-4xl mx-auto">

        {/* Back to Payment Management */}
        <Link to={createPageUrl('InstructorPayments')} className="inline-flex items-center gap-2 text-[#071739] hover:text-[#F7B602] mb-4 transition-colors">
          <ArrowLeft className="w-4 h-4" />
          <span className="text-sm font-medium">Back to Payment Management</span>
        </Link>

        {/* Header */}
        <div className="text-center mb-8">
          <div className="flex justify-center mb-3">
            <div className="bg-[#F7B602]/20 p-3 rounded-full">
              <Star className="w-7 h-7 text-[#F7B602]" />
            </div>
          </div>
          <h1 className="text-3xl font-bold text-[#071739]">Instructor Subscription</h1>
          <p className="text-slate-500 mt-2">Access all Tacholator features for your driving school</p>
        </div>

        {/* Success banner */}
        {successMessage && (
          <div className="mb-6 bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-start gap-3">
            <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-emerald-800">You're all set!</p>
              <p className="text-emerald-700 text-sm">{successMessage}</p>
            </div>
          </div>
        )}

        {/* Error banner */}
        {errorMessage && (
          <div className="mb-6 bg-rose-50 border border-rose-200 rounded-xl p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-rose-800">That didn't work</p>
              <p className="text-rose-700 text-sm">{errorMessage}</p>
            </div>
          </div>
        )}

        {/* Current subscription */}
        {showStatusCard && (
          <div className="mb-6">
            <SubscriptionStatusCard
              phase={phase}
              provider={verifiedProvider}
              billingPeriod={billingPeriod ?? subscription?.billingPeriod}
              endsAt={endsAt ?? subscription?.currentPeriodEndAt}
              cancellationScheduled={cancellationScheduled}
              monthlyLabel={monthlyLabel}
              yearlyLabel={yearlyLabel}
            >
              {isTrialing && (
                <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                  <strong>How it works:</strong> your card will be charged on{' '}
                  <strong>{formatDate(endsAt ?? subscription?.trialEndAt)}</strong> when the trial ends.
                  Cancel before then and you won't be charged at all.
                </p>
              )}

              {storeManagementUrl && (
                <a
                  href={storeManagementUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#071739] px-3 py-2 text-sm font-medium text-white"
                >
                  <ExternalLink className="w-4 h-4" />
                  Manage in {PROVIDER_LABEL[verifiedProvider]}
                </a>
              )}

              {!stripeManaged && !storeManagementUrl && (
                <p className="rounded-lg bg-slate-100 p-3 text-xs text-slate-600">
                  We could not identify which provider holds this subscription. Please contact support and we will help you manage it.
                </p>
              )}
            </SubscriptionStatusCard>
          </div>
        )}

        {/* Verification unavailable */}
        {!hasValidSub && !confirming && isEligibilityError && (
          <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-semibold text-amber-800">We could not check your subscription history</p>
              <p className="text-amber-700 text-sm">
                Purchases are closed until this check succeeds, so you are not charged twice.
              </p>
              <Button
                variant="outline"
                onClick={() => refetchEligibility()}
                className="mt-3 border-[#071739] text-[#071739]"
              >
                <RefreshCw className="w-4 h-4 mr-2" />Try again
              </Button>
            </div>
          </div>
        )}

        {/* An existing subscription or checkout blocks a new purchase */}
        {!hasValidSub && !confirming && purchaseBlocked && (
          <div className="mb-6 bg-slate-100 border border-slate-200 rounded-xl p-4 flex items-start gap-3">
            <Shield className="w-5 h-5 text-[#071739] shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-semibold text-[#071739]">A purchase cannot be started yet</p>
              <p className="text-slate-600 text-sm">{eligibility.message}</p>

              {eligibility.existingSubscription?.provider && (
                <p className="text-xs text-slate-500 mt-2">
                  Provider: {PROVIDER_LABEL[eligibility.existingSubscription.provider] || eligibility.existingSubscription.provider}
                  {eligibility.existingSubscription.endsAt
                    ? ` · access until ${formatDate(eligibility.existingSubscription.endsAt)}`
                    : ''}
                </p>
              )}

              <div className="flex flex-wrap gap-2 mt-3">
                {eligibility.reason === 'checkout_outstanding' && eligibility.openCheckouts === 1 && (
                  <Button
                    onClick={handleResumeCheckout}
                    disabled={!!subscribing}
                    className="bg-[#F7B602] text-[#071739] hover:bg-[#d99f02] font-semibold"
                  >
                    {subscribing === 'resume'
                      ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Opening…</>
                      : 'Resume checkout'}
                  </Button>
                )}

                {eligibility.action === 'manage_subscription' && eligibility.existingSubscription?.provider === 'stripe' && (
                  <Button
                    variant="outline"
                    onClick={handleManagePayment}
                    disabled={openingPortal}
                    className="border-[#071739] text-[#071739]"
                  >
                    {openingPortal
                      ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Opening…</>
                      : <><CreditCard className="w-4 h-4 mr-2" />Manage Subscription</>}
                  </Button>
                )}

                {eligibility.action === 'manage_subscription' && STORE_MANAGEMENT_URL[eligibility.existingSubscription?.provider] && (
                  <a
                    href={STORE_MANAGEMENT_URL[eligibility.existingSubscription.provider]}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-[#071739] px-3 py-2 text-sm font-medium text-white"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Manage in {PROVIDER_LABEL[eligibility.existingSubscription.provider]}
                  </a>
                )}

                {eligibility.action === 'retry_verification' && (
                  <Button
                    variant="outline"
                    onClick={() => refetchEligibility()}
                    className="border-[#071739] text-[#071739]"
                  >
                    <RefreshCw className="w-4 h-4 mr-2" />Check again
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Trial banner — neutral wording, no trial is promised */}
        {!hasValidSub && !confirming && (
          <div className="text-center mb-6">
            {phase === 'expired' && hadSubscription && (
              <p className="text-slate-500 text-sm">Your subscription has ended. Choose a plan to reactivate.</p>
            )}
            {phase === 'expired' && subscription?.status === 'trialing' && (
              <p className="text-slate-500 text-sm">Your free trial has ended. Choose a plan to continue.</p>
            )}
            {!hadSubscription && canPurchase && (
              <div className="inline-flex items-center gap-2 bg-[#F7B602]/10 border border-[#F7B602]/30 rounded-full px-4 py-2 text-[#071739] font-semibold text-sm">
                <Zap className="w-4 h-4 text-[#F7B602]" />
                Choose a plan to activate Instructor Pro
              </div>
            )}
          </div>
        )}

        {/* Confirming checkout */}
        {confirming && !hasValidSub && (
          <Card className="mb-8 border-2 border-[#F7B602]">
            <CardContent className="p-8 flex flex-col items-center text-center gap-2">
              <Loader2 className="w-8 h-8 animate-spin text-[#F7B602]" />
              <h2 className="text-lg font-bold text-[#071739]">Confirming your subscription</h2>
              <p className="text-slate-500 text-sm">
                This usually takes a few seconds. Please don't start a second checkout.
              </p>
            </CardContent>
          </Card>
        )}

        {/* Plan cards */}
        {!confirming && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
          {plans.map((plan) => {
            const isCurrentPlan = hasValidSub && (billingPeriod ?? subscription?.billingPeriod) === plan.id;
            const isYearlyUpgrade = plan.id === 'yearly' && canUpgrade;
            const isDowngradeBlocked = hasValidSub && plan.id === 'monthly' && (billingPeriod ?? subscription?.billingPeriod) === 'yearly';
            const showBadge = plan.badge && !hasValidSub && (plan.id !== 'yearly' || !!savings);

            return (
              <Card
                key={plan.id}
                className={`relative flex flex-col ${
                  isCurrentPlan
                    ? 'border-[#F7B602] border-2 shadow-lg'
                    : showBadge
                    ? 'border-[#F7B602] border-2 shadow-lg'
                    : 'border-slate-200'
                }`}
              >
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  {isCurrentPlan ? (
                    <Badge className="bg-emerald-500 text-white font-semibold px-3 py-1">Current Plan</Badge>
                  ) : showBadge ? (
                    <Badge className="bg-[#F7B602] text-[#071739] font-semibold px-3 py-1">{plan.badge}</Badge>
                  ) : null}
                </div>

                <CardHeader className="pb-2 pt-6">
                  <CardTitle className="text-lg text-[#071739]">{plan.name}</CardTitle>
                  <div className="flex items-end gap-1 mt-1">
                    <span className="text-4xl font-bold text-[#071739]">{plan.price}</span>
                    <span className="text-slate-500 mb-1">{plan.period}</span>
                  </div>
                  <p className="text-sm text-slate-400">{plan.priceNote}</p>
                  {plan.monthlyEquivalent && (
                    <p className="text-xs text-slate-500 font-medium">{plan.monthlyEquivalent}</p>
                  )}
                </CardHeader>

                <CardContent className="flex flex-col flex-1 gap-4 pt-2">
                  {plan.id === 'yearly' && savings && <SavingsBreakdown savings={savings} />}

                  <ul className="space-y-2 flex-1">
                    {FEATURES.map((f) => (
                      <li key={f} className="flex items-center gap-2 text-sm text-slate-700">
                        <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0" />
                        {f}
                      </li>
                    ))}
                  </ul>

                  {isCurrentPlan ? (
                    <Button disabled className="w-full mt-2 bg-slate-100 text-slate-400 cursor-not-allowed">
                      <CheckCircle className="w-4 h-4 mr-2" /> Current Plan
                    </Button>
                  ) : isYearlyUpgrade ? (
                    <Button
                      onClick={() => setShowUpgradeDialog(true)}
                      className="w-full mt-2 bg-[#F7B602] text-[#071739] hover:bg-[#d99f02] font-semibold"
                    >
                      <Star className="w-4 h-4 mr-1" /> Upgrade Now
                    </Button>
                  ) : isDowngradeBlocked ? (
                    <Button disabled className="w-full mt-2 bg-slate-100 text-slate-400 cursor-not-allowed">
                      Not Available
                    </Button>
                  ) : !hasValidSub && canPurchase ? (
                    <Button
                      onClick={() => handleStartTrial(plan.id)}
                      disabled={!!subscribing || !pricingReady}
                      className={`w-full mt-2 ${showBadge ? 'bg-[#F7B602] text-[#071739] hover:bg-[#d99f02]' : 'bg-[#071739] text-white hover:bg-[#0a1f4e]'}`}
                    >
                      {subscribing === plan.id
                        ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Redirecting to Stripe...</>
                        : !pricingReady
                          ? (pricingPending ? 'Checking price…' : 'Pricing unavailable')
                          : hadSubscription ? 'Continue to Checkout' : 'Subscribe'
                      }
                    </Button>
                  ) : !hasValidSub ? (
                    <Button disabled className="w-full mt-2 bg-slate-100 text-slate-400 cursor-not-allowed">
                      {isEligibilityError
                        ? 'Verification unavailable'
                        : isEligibilityLoading || !eligibility
                          ? 'Checking availability…'
                          : 'Not available right now'}
                    </Button>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
        )}

        {/* Management actions */}
        {hasValidSub && (
          <div className="flex flex-wrap justify-center gap-3 mb-8">
            <Button variant="outline" onClick={() => navigate('/')} className="border-[#071739] text-[#071739]">
              Go to Dashboard
            </Button>

            {stripeManaged && (
              <>
                <Button
                  variant="outline"
                  onClick={handleManagePayment}
                  disabled={openingPortal}
                  className="border-[#071739] text-[#071739]"
                >
                  {openingPortal
                    ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Opening...</>
                    : <><CreditCard className="w-4 h-4 mr-2" />Manage Payment Method</>}
                </Button>
                {!cancellationScheduled && (
                  <Button
                    variant="outline"
                    onClick={() => setShowCancelDialog(true)}
                    className="border-rose-300 text-rose-600 hover:bg-rose-50"
                  >
                    {isTrialing ? 'Cancel Trial' : 'Cancel Plan'}
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {/* Trust badges */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            { icon: Shield, title: 'Cancel Anytime', desc: 'Cancel before your renewal and pay nothing further. No questions asked.' },
            { icon: CreditCard, title: 'Secure Payments', desc: 'Payments processed securely. Your card details are never stored by us.' },
            { icon: Calendar, title: 'Instant Access', desc: 'Get full access to all features as soon as your subscription starts.' }
          ].map(({ icon: Icon, title, desc }) => (
            <Card key={title} className="text-center p-4 border-slate-200">
              <div className="flex justify-center mb-2">
                <Icon className="w-6 h-6 text-[#F7B602]" />
              </div>
              <h3 className="font-semibold text-[#071739] text-sm">{title}</h3>
              <p className="text-xs text-slate-500 mt-1">{desc}</p>
            </Card>
          ))}
        </div>

      </div>

      {/* Upgrade Dialog */}
      <AlertDialog open={showUpgradeDialog} onOpenChange={setShowUpgradeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Upgrade to Annual Plan?</AlertDialogTitle>
            <AlertDialogDescription>
              You'll switch from {monthlyLabel}/month to {yearlyLabel}/year{savings ? ` — saving ${savings.savingLabel}` : ''}. The change takes effect immediately and any unused days on your current cycle will be prorated.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={upgrading}>Keep Monthly</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleUpgrade}
              disabled={upgrading}
              className="bg-[#F7B602] text-[#071739] hover:bg-[#d99f02]"
            >
              {upgrading ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Upgrading...</> : 'Yes, Upgrade to Annual'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cancel Dialog */}
      <AlertDialog open={showCancelDialog} onOpenChange={setShowCancelDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isTrialing ? 'Cancel your free trial?' : 'Cancel your subscription?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isTrialing
                ? 'Your trial will end immediately and you will not be charged. You can resubscribe at any time.'
                : `Your subscription will remain active until ${nextBillingDate}, then it will not renew.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Keep Subscription</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleCancel}
              disabled={cancelling}
              className="bg-rose-600 hover:bg-rose-700"
            >
              {cancelling ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Cancelling...</> : 'Yes, Cancel'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}