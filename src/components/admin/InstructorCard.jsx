import React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Car, Users, ChevronRight, CreditCard, CheckCircle, Clock, AlertTriangle, XCircle, Minus } from 'lucide-react';
import { getSubscriptionDisplay, formatSubscriptionDate } from '@/lib/subscriptionDisplay';

const STATUS_ICONS = {
  active: CheckCircle,
  trialing: Clock,
  past_due: AlertTriangle,
  grace: AlertTriangle,
  cancelled: XCircle,
  expired: XCircle,
  none: Minus,
  unavailable: AlertTriangle,
};

function SubscriptionBadge({ display }) {
  const Icon = STATUS_ICONS[display.status] || Minus;

  return (
    <Badge className={`${display.badgeClass} flex items-center gap-1 text-xs`}>
      <Icon className="w-3 h-3" />
      {display.label}
    </Badge>
  );
}

export default function InstructorCard({ user, instructor, pupilCount, subscription, subscriptionsUnavailable = false, onClick }) {
  const name = instructor?.name || user.full_name || user.email;
  const display = getSubscriptionDisplay(subscription, { unavailable: subscriptionsUnavailable });

  const trialEnds = formatSubscriptionDate(display.trialEndsAt);
  const renews = formatSubscriptionDate(display.renewsAt);
  const accessEnds = formatSubscriptionDate(display.accessEndsAt);
  // Stripe Connect payout status, deliberately shown as the provider only: it
  // says nothing about whether the subscription is active.
  const stripeConnected = !!instructor?.stripeAccountStatus && instructor.stripeAccountStatus !== 'not_connected';

  return (
    <Card
      className="border border-slate-100 shadow-sm hover:shadow-md transition-all cursor-pointer hover:border-[#F7B602]/50 group"
      onClick={onClick}
    >
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-[#F7B602]/20 flex items-center justify-center shrink-0">
              <Car className="w-5 h-5 text-[#071739]" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-[#071739] truncate">{name}</p>
              <p className="text-xs text-slate-400 truncate">{user.email}</p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1 group-hover:text-[#F7B602] transition-colors" />
        </div>

        <div className="mt-4 flex flex-wrap gap-2 items-center">
          <SubscriptionBadge display={display} />
          {display.billingPeriodLabel && (
            <Badge variant="outline" className="text-xs">{display.billingPeriodLabel}</Badge>
          )}
          <Badge variant="outline" className="text-xs flex items-center gap-1">
            <Users className="w-3 h-3" />
            {pupilCount} pupil{pupilCount !== 1 ? 's' : ''}
          </Badge>
          {stripeConnected && (
            <Badge className="text-xs flex items-center gap-1 bg-slate-100 text-slate-600">
              <CreditCard className="w-3 h-3" />
              Stripe
            </Badge>
          )}
        </div>

        {trialEnds && (
          <p className="text-xs text-slate-400 mt-2">Trial ends {trialEnds}</p>
        )}
        {renews && (
          <p className="text-xs text-slate-400 mt-2">Renews {renews}</p>
        )}
        {accessEnds && (
          <p className="text-xs text-slate-400 mt-2">
            {display.accessEnded ? `Access ended ${accessEnds}` : `Access ends ${accessEnds}`}
          </p>
        )}
      </CardContent>
    </Card>
  );
}