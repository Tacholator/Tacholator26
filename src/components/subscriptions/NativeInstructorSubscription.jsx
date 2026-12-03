import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { createPageUrl } from '@/utils';
import { useAuth } from '@/lib/AuthContext';
import { useInstructorSubscription } from '@/hooks/useInstructorSubscription';
import { formatMoney, deriveAnnualSavings } from '@/lib/subscriptionPricing';
import {
  isRevenueCatEnabled,
  isRevenueCatAvailable,
  getRevenueCatOfferings,
  purchaseInstructorPro,
  restoreRevenueCatPurchases,
  classifyRevenueCatError,
  PurchaseBlockedError
} from '@/services/revenueCat';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import SubscriptionStatusCard from '@/components/subscriptions/SubscriptionStatusCard';
import SavingsBreakdown from '@/components/subscriptions/SavingsBreakdown';
import {
  ArrowLeft, Star, Shield, CheckCircle, Loader2, AlertTriangle,
  RefreshCw, ExternalLink, Store, CreditCard, Info
} from 'lucide-react';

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

function planFromPackage(pkg) {
  const product = pkg?.product;
  if (!product) return null;

  const amount = typeof product.price === 'number' && Number.isFinite(product.price)
    ? product.price
    : null;
  const currency = typeof product.currencyCode === 'string' ? product.currencyCode : null;
  const label = typeof product.priceString === 'string' && product.priceString.trim()
    ? product.priceString
    : formatMoney(amount, currency);

  if (!label) return null;

  return { amount, currency, label, packageId: pkg.identifier };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Instructor Pro inside the iOS / Android app.
 *
 * Store prices are read from the live offering, so the amounts shown are the
 * amounts the store will charge in the customer's own currency. Access is never
 * granted here: a completed purchase only asks the server to confirm, and the
 * screen waits for that verdict.
 */
export default function NativeInstructorSubscription() {
  const { user } = useAuth();

  const {
    phase,
    hasValidSub,
    hasVerifiedAccess,
    isLoading,
    provider,
    billingPeriod,
    endsAt,
    cancellationScheduled,
    subscription,
    refetch
  } = useInstructorSubscription(user?.id, { includeEntitlement: true });

  const [selectedPlan, setSelectedPlan] = useState('yearly');
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [blocked, setBlocked] = useState(null);
  const [confirmationPending, setConfirmationPending] = useState(false);

  const accountRef = useRef(user?.id ?? null);
  useEffect(() => {
    accountRef.current = user?.id ?? null;
  }, [user?.id]);

  const storeConfigured = isRevenueCatEnabled() && isRevenueCatAvailable();

  const {
    data: offerings,
    isLoading: isOfferingsLoading,
    isError: isOfferingsError,
    refetch: refetchOfferings
  } = useQuery({
    queryKey: ['revenueCatOfferings', user?.id],
    queryFn: async () => {
      const result = await getRevenueCatOfferings();
      const offering = result?.all?.default ?? null;
      if (!offering) return { monthly: null, annual: null };

      return {
        monthly: offering.availablePackages.find((item) => item.identifier === '$rc_monthly') ?? null,
        annual: offering.availablePackages.find((item) => item.identifier === '$rc_annual') ?? null
      };
    },
    enabled: !!user?.id && storeConfigured,
    staleTime: 5 * 60 * 1000,
    retry: false
  });

  const monthlyPlan = planFromPackage(offerings?.monthly);
  const annualPlan = planFromPackage(offerings?.annual);

  // Only two prices quoted in the same currency by the same store may be compared.
  const savings = monthlyPlan?.amount != null
    && annualPlan?.amount != null
    && monthlyPlan.currency
    && monthlyPlan.currency === annualPlan.currency
    ? deriveAnnualSavings(monthlyPlan.amount, annualPlan.amount, monthlyPlan.currency)
    : null;

  const hasAccess = hasValidSub || hasVerifiedAccess;
  const purchasesEnabled = storeConfigured && !!monthlyPlan && !!annualPlan;

  const selectedPrice = selectedPlan === 'monthly' ? monthlyPlan : annualPlan;

  // Asks the server to verify with Revenue directly, so a purchase confirms
  // without waiting for a webhook. A failure returns nothing and only falls back
  // to the stored verdict; it never grants access by itself.
  const requestAuthoritativeRefresh = useCallback(async () => {
    try {
      const response = await base44.functions.invoke('refreshInstructorEntitlement', {});
      return response?.data ?? null;
    } catch {
      return null;
    }
  }, []);

  const confirmWithBackend = useCallback(async (source) => {
    const accountAtStart = accountRef.current;
    setBusy('verify');
    setConfirmationPending(false);

    const accountChanged = () => {
      setNotice({
        tone: 'error',
        title: 'Account changed',
        text: 'Your account changed before the purchase could be confirmed. Please sign in again to check your subscription.'
      });
    };

    try {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (accountRef.current !== accountAtStart) {
          accountChanged();
          return;
        }

        // The first attempt has the server verify with RevenueCat directly, so a
        // purchase confirms without waiting for a webhook. Later attempts read
        // the stored state, which the webhook also writes.
        const verified = attempt === 0 ? await requestAuthoritativeRefresh() : null;

        if (accountRef.current !== accountAtStart) {
          accountChanged();
          return;
        }

        const entitlement = verified ?? (await refetch());

        if (entitlement?.state === 'valid') {
          // Align the screen with the state the server has just verified.
          if (verified) await refetch();
          setBlocked(null);
          setNotice({
            tone: 'success',
            title: source === 'restore' ? 'Purchases restored' : 'Subscription active',
            text: source === 'restore'
              ? 'Your existing subscription has been confirmed and access is restored.'
              : 'Your purchase was confirmed and Instructor Pro is now active.'
          });
          return;
        }

        await sleep(3000);
      }

      setConfirmationPending(true);
      setNotice({
        tone: 'info',
        title: 'Confirming your subscription',
        text: 'Your purchase is being confirmed. You do not need to purchase again.'
      });
    } finally {
      setBusy(null);
    }
  }, [refetch, requestAuthoritativeRefresh]);

  const handlePurchase = async () => {
    if (busy || !purchasesEnabled) return;

    const plan = selectedPlan;
    const chosen = plan === 'monthly' ? monthlyPlan : annualPlan;

    if (!chosen) {
      setNotice({
        tone: 'error',
        title: 'Plan unavailable',
        text: 'That plan is not available from the store right now. Please try again later.'
      });
      return;
    }

    const accountAtStart = accountRef.current;

    setBusy('purchase');
    setNotice(null);
    setBlocked(null);
    setConfirmationPending(false);

    try {
      await purchaseInstructorPro(chosen.packageId, {
        // Fresh backend verification, inside the transaction guard and
        // immediately before the store is invoked. A cached verdict is never used.
        preflight: async () => {
          const res = await base44.functions.invoke('getInstructorPurchaseEligibility', {
            target: 'native',
            billingPeriod: plan
          });

          if (accountRef.current !== accountAtStart) {
            throw new Error('Authenticated account changed');
          }

          const verdict = res?.data ?? null;

          if (!verdict || verdict.eligible !== true || verdict.target !== 'native') {
            throw new PurchaseBlockedError(verdict);
          }
        }
      });

      await confirmWithBackend('purchase');
    } catch (error) {
      if (error instanceof PurchaseBlockedError) {
        setBlocked(error.verdict);
        setNotice({
          tone: 'info',
          title: 'This purchase is not available',
          text: error.message
        });
      } else if (error?.message === 'Authenticated account changed') {
        setNotice({
          tone: 'error',
          title: 'Account changed',
          text: 'Your account changed during checkout, so nothing was purchased. Please sign in again and retry.'
        });
      } else {
        const classified = classifyRevenueCatError(error);

        if (classified.type === 'cancelled') {
          setNotice(null);
        } else if (classified.type === 'pending') {
          setConfirmationPending(true);
          setNotice({ tone: 'info', title: 'Payment pending', text: classified.message });
        } else {
          setNotice({ tone: 'error', title: 'Purchase not completed', text: classified.message });
        }
      }
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async () => {
    if (busy || !storeConfigured) return;

    setBusy('restore');
    setNotice(null);
    setBlocked(null);

    try {
      // Restoring is not a new purchase, so it never asks for purchase eligibility.
      await restoreRevenueCatPurchases();
      await confirmWithBackend('restore');
    } catch (error) {
      const classified = classifyRevenueCatError(error);
      setNotice(
        classified.type === 'cancelled'
          ? null
          : { tone: 'error', title: 'Restore not completed', text: classified.message }
      );
    } finally {
      setBusy(null);
    }
  };

  const handleRetryVerification = () => {
    if (busy) return;
    confirmWithBackend('verify');
  };

  const manageUrl = provider === 'apple' || provider === 'google'
    ? STORE_MANAGEMENT_URL[provider]
    : null;

  const noticeStyles = {
    success: { frame: 'bg-emerald-50 border-emerald-200', title: 'text-emerald-800', text: 'text-emerald-700', icon: CheckCircle, iconClass: 'text-emerald-600' },
    error: { frame: 'bg-rose-50 border-rose-200', title: 'text-rose-800', text: 'text-rose-700', icon: AlertTriangle, iconClass: 'text-rose-600' },
    info: { frame: 'bg-amber-50 border-amber-200', title: 'text-amber-800', text: 'text-amber-700', icon: Info, iconClass: 'text-amber-600' }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <Loader2 className="h-8 w-8 animate-spin text-[#F7B602]" />
      </div>
    );
  }

  const NoticeIcon = notice ? noticeStyles[notice.tone].icon : null;

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      <div className="mx-auto max-w-3xl">

        <Link
          to={createPageUrl('InstructorPayments')}
          className="mb-4 inline-flex items-center gap-2 text-[#071739] transition-colors hover:text-[#F7B602]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span className="text-sm font-medium">Back to Payment Management</span>
        </Link>

        <div className="mb-6 text-center">
          <div className="mb-3 flex justify-center">
            <div className="rounded-full bg-[#F7B602]/20 p-3">
              <Star className="h-7 w-7 text-[#F7B602]" />
            </div>
          </div>
          <h1 className="text-3xl font-bold text-[#071739]">Instructor Pro</h1>
          <p className="mt-2 text-slate-500">
            Access all Tacholator features for your driving school
          </p>
        </div>

        {notice && NoticeIcon && (
          <div className={`mb-5 flex items-start gap-3 rounded-xl border p-4 ${noticeStyles[notice.tone].frame}`}>
            <NoticeIcon className={`mt-0.5 h-5 w-5 shrink-0 ${noticeStyles[notice.tone].iconClass}`} />
            <div className="min-w-0">
              <p className={`font-semibold ${noticeStyles[notice.tone].title}`}>{notice.title}</p>
              <p className={`text-sm ${noticeStyles[notice.tone].text}`}>{notice.text}</p>
            </div>
          </div>
        )}

        {confirmationPending && (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-[#F7B602]/40 bg-[#F7B602]/10 p-4">
            <p className="flex-1 text-sm text-[#071739]">
              Your purchase is being confirmed. You do not need to purchase again.
              Checking the status will not charge you twice.
            </p>
            <Button
              onClick={handleRetryVerification}
              disabled={!!busy}
              className="bg-[#071739] text-white hover:bg-[#0a1f4e]"
            >
              {busy === 'verify'
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking…</>
                : <><RefreshCw className="mr-2 h-4 w-4" />Check Subscription Status</>}
            </Button>
          </div>
        )}

        {(hasAccess || phase === 'expired' || phase === 'grace' || phase === 'billing_issue') && (
          <div className="mb-6">
            <SubscriptionStatusCard
              phase={phase}
              provider={provider}
              billingPeriod={billingPeriod ?? subscription?.billingPeriod}
              endsAt={endsAt}
              cancellationScheduled={cancellationScheduled}
              monthlyLabel={monthlyPlan?.label}
              yearlyLabel={annualPlan?.label}
            >
              {manageUrl && (
                <a
                  href={manageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#071739] px-3 py-2 text-sm font-medium text-white"
                >
                  <ExternalLink className="h-4 w-4" />
                  Manage in {PROVIDER_LABEL[provider]}
                </a>
              )}

              {provider === 'stripe' && (
                <p className="rounded-lg bg-slate-100 p-3 text-xs text-slate-600">
                  This subscription is billed through Stripe. To change or cancel it,
                  sign in to Tacholator on the web and open Payment Management.
                </p>
              )}

              {!provider && (
                <p className="rounded-lg bg-slate-100 p-3 text-xs text-slate-600">
                  We could not identify which store or provider holds this subscription.
                  Please contact support and we will help you manage it.
                </p>
              )}
            </SubscriptionStatusCard>
          </div>
        )}

        {blocked && (
          <Card className="mb-6 border-slate-200">
            <CardContent className="p-5">
              <div className="flex items-start gap-3">
                <Shield className="mt-0.5 h-5 w-5 shrink-0 text-[#F7B602]" />
                <div className="min-w-0">
                  <p className="font-semibold text-[#071739]">A subscription is already in place</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {blocked.message || 'A purchase cannot be started for this account right now.'}
                  </p>
                  {blocked.existingSubscription?.provider && (
                    <p className="mt-2 text-xs text-slate-500">
                      Provider: {PROVIDER_LABEL[blocked.existingSubscription.provider] || blocked.existingSubscription.provider}
                      {blocked.existingSubscription.endsAt
                        ? ` · access until ${new Date(blocked.existingSubscription.endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`
                        : ''}
                    </p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {!hasAccess && (
          <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2">
            {[
              { id: 'monthly', name: 'Monthly', plan: monthlyPlan, period: '/month', note: 'Billed monthly', badge: null },
              { id: 'yearly', name: 'Annual', plan: annualPlan, period: '/year', note: 'Billed annually', badge: savings ? 'Best Value' : null }
            ].map((option) => {
              const isSelected = selectedPlan === option.id;
              const priceLabel = option.plan?.label
                ?? (isOfferingsLoading ? 'Checking price…' : 'Price unavailable');

              return (
                <Card
                  key={option.id}
                  className={`relative flex flex-col ${isSelected ? 'border-2 border-[#F7B602] shadow-lg' : 'border-slate-200'}`}
                >
                  {option.badge && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                      <Badge className="bg-[#F7B602] px-3 py-1 font-semibold text-[#071739]">
                        {option.badge}
                      </Badge>
                    </div>
                  )}

                  <CardHeader className="pb-2 pt-6">
                    <CardTitle className="text-lg text-[#071739]">{option.name}</CardTitle>
                    <div className="mt-1 flex items-end gap-1">
                      <span className="text-3xl font-bold text-[#071739]">{priceLabel}</span>
                      <span className="mb-1 text-slate-500">{option.period}</span>
                    </div>
                    <p className="text-sm text-slate-400">{option.note}</p>
                  </CardHeader>

                  <CardContent className="flex flex-1 flex-col gap-3 pt-2">
                    {option.id === 'yearly' && <SavingsBreakdown savings={savings} />}

                    <Button
                      onClick={() => setSelectedPlan(option.id)}
                      variant="outline"
                      className={`w-full ${isSelected ? 'border-[#F7B602] text-[#071739]' : 'border-slate-300 text-slate-600'}`}
                    >
                      {isSelected
                        ? <><CheckCircle className="mr-2 h-4 w-4 text-[#F7B602]" />Selected</>
                        : 'Choose this plan'}
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {!hasAccess && (
          <div className="mb-6 space-y-3">
            {purchasesEnabled ? (
              <Button
                onClick={handlePurchase}
                disabled={!!busy}
                className="w-full bg-[#F7B602] py-6 text-base font-semibold text-[#071739] hover:bg-[#d99f02]"
              >
                {busy === 'purchase'
                  ? <><Loader2 className="mr-2 h-5 w-5 animate-spin" />Contacting the store…</>
                  : `Subscribe — ${selectedPrice?.label ?? ''}${selectedPlan === 'monthly' ? '/month' : '/year'}`}
              </Button>
            ) : (
              <Card className="border-slate-200">
                <CardContent className="p-5">
                  <div className="flex items-start gap-3">
                    <Store className="mt-0.5 h-5 w-5 shrink-0 text-[#F7B602]" />
                    <div className="min-w-0">
                      <p className="font-semibold text-[#071739]">
                        {storeConfigured ? 'Store prices could not be loaded' : 'In-app purchases are not available'}
                      </p>
                      <p className="mt-1 text-sm text-slate-600">
                        {storeConfigured
                          ? 'We could not reach the store, so we cannot show verified prices or take a purchase right now.'
                          : 'Subscription purchases are not available in this version of the app. Your existing subscription is shown above if you have one.'}
                      </p>
                      {storeConfigured && (
                        <Button
                          onClick={() => refetchOfferings()}
                          variant="outline"
                          className="mt-3 border-[#071739] text-[#071739]"
                        >
                          <RefreshCw className="mr-2 h-4 w-4" />Try again
                        </Button>
                      )}
                      {isOfferingsError && storeConfigured && (
                        <p className="mt-2 text-xs text-slate-500">
                          The store did not return a monthly and annual plan for Instructor Pro.
                        </p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            <Button
              onClick={handleRestore}
              disabled={!!busy || !storeConfigured}
              variant="outline"
              className="w-full border-[#071739] py-5 text-[#071739]"
            >
              {busy === 'restore'
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Restoring…</>
                : <><RefreshCw className="mr-2 h-4 w-4" />Restore Purchases</>}
            </Button>

            <p className="text-center text-xs text-slate-500">
              Restoring does not start a new purchase. It only re-checks a subscription you already own.
            </p>
          </div>
        )}

        <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-[#F7B602]" />
            <h3 className="text-sm font-semibold text-[#071739]">Billing and renewal</h3>
          </div>
          <ul className="space-y-1 text-xs text-slate-600">
            <li>Payment is charged to your {provider === 'google' ? 'Google Play' : 'App Store'} account at confirmation of purchase.</li>
            <li>Your subscription renews automatically unless you cancel at least 24 hours before the period ends.</li>
            <li>Manage or cancel at any time in your {provider === 'google' ? 'Google Play' : 'App Store'} subscription settings.</li>
            <li>A free trial is only shown when the store confirms you are eligible for one.</li>
          </ul>
        </div>

        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            { icon: Shield, title: 'Cancel Anytime', desc: 'Cancel in your store settings. No questions asked.' },
            { icon: CreditCard, title: 'Secure Payments', desc: 'Handled by the store. Your card details never reach us.' },
            { icon: Star, title: 'One Subscription', desc: 'The same Instructor Pro access on web, iOS and Android.' }
          ].map(({ icon: Icon, title, desc }) => (
            <Card key={title} className="border-slate-200 p-4 text-center">
              <div className="mb-2 flex justify-center">
                <Icon className="h-6 w-6 text-[#F7B602]" />
              </div>
              <h3 className="text-sm font-semibold text-[#071739]">{title}</h3>
              <p className="mt-1 text-xs text-slate-500">{desc}</p>
            </Card>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pb-6 text-xs text-slate-500">
          <Link to={createPageUrl('SubscriptionTerms')} className="underline hover:text-[#071739]">
            Terms of Use
          </Link>
          <Link to={createPageUrl('PrivacyPolicy')} className="underline hover:text-[#071739]">
            Privacy Policy
          </Link>
          <Link to={createPageUrl('ContactSupport')} className="underline hover:text-[#071739]">
            Contact support
          </Link>
        </div>

      </div>
    </div>
  );
}