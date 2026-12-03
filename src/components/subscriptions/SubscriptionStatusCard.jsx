import React from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { CheckCircle, Clock, AlertTriangle, ShieldAlert, XCircle } from 'lucide-react';

/**
 * The instructor's current subscription, shown the same way on web and native.
 *
 * It only ever reports what has been verified: the provider that owns the
 * subscription, the plan, and the date access actually ends. Nothing here is
 * inferred from a local flag.
 */

const PROVIDER_LABEL = {
  stripe: 'Stripe',
  apple: 'Apple App Store',
  google: 'Google Play'
};

const PRESENTATION = {
  active: {
    title: 'Subscription Active',
    icon: CheckCircle,
    frame: 'border-2 border-emerald-400',
    halo: 'bg-emerald-100',
    iconClass: 'text-emerald-600',
    badge: { label: 'Active', className: 'bg-emerald-500 text-white' }
  },
  cancelling: {
    title: 'Subscription Active',
    icon: CheckCircle,
    frame: 'border-2 border-emerald-400',
    halo: 'bg-emerald-100',
    iconClass: 'text-emerald-600',
    badge: { label: 'Cancels at period end', className: 'bg-amber-500 text-white' }
  },
  trial: {
    title: 'Free Trial Active',
    icon: Clock,
    frame: 'border-2 border-[#F7B602]',
    halo: 'bg-[#F7B602]/20',
    iconClass: 'text-[#F7B602]',
    badge: { label: 'Trial', className: 'bg-[#F7B602] text-[#071739]' }
  },
  grace: {
    title: 'Payment Grace Period',
    icon: ShieldAlert,
    frame: 'border-2 border-amber-300',
    halo: 'bg-amber-100',
    iconClass: 'text-amber-600',
    badge: { label: 'Grace period', className: 'bg-amber-500 text-white' }
  },
  billing_issue: {
    title: 'Payment Issue',
    icon: AlertTriangle,
    frame: 'border-2 border-amber-300',
    halo: 'bg-amber-100',
    iconClass: 'text-amber-600',
    badge: { label: 'Action needed', className: 'bg-amber-500 text-white' }
  },
  expired: {
    title: 'Subscription Ended',
    icon: XCircle,
    frame: 'border-slate-200',
    halo: 'bg-slate-100',
    iconClass: 'text-slate-500',
    badge: null
  }
};

function formatDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function daysUntil(value) {
  if (!value) return null;
  const end = Date.parse(value);
  if (!Number.isFinite(end)) return null;
  return Math.max(0, Math.ceil((end - Date.now()) / (1000 * 60 * 60 * 24)));
}

export default function SubscriptionStatusCard({
  phase,
  provider,
  billingPeriod,
  endsAt,
  cancellationScheduled,
  monthlyLabel,
  yearlyLabel,
  className = '',
  children
}) {
  const presentation = PRESENTATION[phase];
  if (!presentation) return null;

  const { title, icon: Icon, frame, halo, iconClass, badge } = presentation;

  const planLabel = billingPeriod === 'yearly'
    ? `Annual Plan${yearlyLabel ? ` — ${yearlyLabel}/year` : ''}`
    : billingPeriod === 'monthly'
      ? `Monthly Plan${monthlyLabel ? ` — ${monthlyLabel}/month` : ''}`
      : null;

  const providerLabel = PROVIDER_LABEL[provider] || null;
  const endDate = formatDate(endsAt);
  const trialDays = phase === 'trial' ? daysUntil(endsAt) : null;

  return (
    <Card className={`${frame} ${className}`}>
      <CardContent className="p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${halo}`}>
            <Icon className={`h-6 w-6 ${iconClass}`} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-[#071739]">{title}</h2>
              {badge && (
                <Badge className={`${badge.className} text-[11px]`}>{badge.label}</Badge>
              )}
            </div>

            {planLabel && <p className="text-sm text-slate-600">{planLabel}</p>}

            {phase === 'trial' && trialDays !== null && (
              <p className="mt-1 text-sm font-semibold text-[#F7B602]">
                {trialDays} day{trialDays === 1 ? '' : 's'} remaining
              </p>
            )}

            <dl className="mt-3 space-y-1 text-sm">
              {providerLabel && (
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-slate-500">Provider</dt>
                  <dd className="font-medium text-[#071739]">{providerLabel}</dd>
                </div>
              )}

              {endDate && (
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-slate-500">
                    {phase === 'expired' ? 'Ended on' : 'Access until'}
                  </dt>
                  <dd className="font-medium text-[#071739]">{endDate}</dd>
                </div>
              )}

              {cancellationScheduled && phase !== 'expired' && (
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-slate-500">Renewal</dt>
                  <dd className="font-medium text-amber-700">
                    Will not renew
                  </dd>
                </div>
              )}
            </dl>

            {children && <div className="mt-4">{children}</div>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}