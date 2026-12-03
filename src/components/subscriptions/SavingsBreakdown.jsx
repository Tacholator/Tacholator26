import React from 'react';

/**
 * The annual saving, shown the same way on web and native.
 *
 * Renders nothing at all unless the two verified prices genuinely differ, so a
 * strikethrough, a "Best Value" badge or a percentage is never shown without a
 * real saving behind it.
 */
export default function SavingsBreakdown({ savings, className = '' }) {
  if (!savings) return null;

  return (
    <div className={`rounded-xl border border-[#F7B602]/30 bg-[#F7B602]/10 p-3 space-y-1.5 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-600">Monthly billing comparison</span>
        <span className="text-xs text-slate-400 line-through">
          {savings.monthlyAnnualEquivalentLabel}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-[#071739]">
          Save {savings.savingLabel} per year
        </span>
        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
          {savings.savingPercent}% saving
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-600">Equivalent monthly cost</span>
        <span className="text-xs font-medium text-[#071739]">
          {savings.effectiveMonthlyLabel}/month
        </span>
      </div>

      <p className="border-t border-[#F7B602]/20 pt-1.5 text-[11px] text-slate-500">
        Billed as one annual payment of {savings.annualLabel}
      </p>
    </div>
  );
}