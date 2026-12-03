import React from 'react';
import { CheckCircle } from 'lucide-react';

export const INSTRUCTOR_PRO_BENEFITS = [
  'Unlimited pupils',
  'Advanced calendar & availability',
  'Automated booking & approvals',
  'Payment management & invoicing',
  'Coursework & homework tools',
  'Progress tracking & reports',
  'Messaging with pupils',
  'Priority support'
];

export default function PlanBenefits({ className = '' }) {
  return (
    <ul className={`space-y-2 ${className}`}>
      {INSTRUCTOR_PRO_BENEFITS.map((benefit) => (
        <li key={benefit} className="flex items-start gap-2 text-sm text-slate-700">
          <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
          <span>{benefit}</span>
        </li>
      ))}
    </ul>
  );
}