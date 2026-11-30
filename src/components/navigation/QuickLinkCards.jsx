import React from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';

const tints = [
  'bg-[#F7B602]/15 text-[#071739]',
  'bg-blue-50 text-blue-600',
  'bg-emerald-50 text-emerald-600',
  'bg-violet-50 text-violet-600',
  'bg-rose-50 text-rose-600',
  'bg-teal-50 text-teal-600',
  'bg-amber-50 text-amber-600',
  'bg-indigo-50 text-indigo-600'
];

export default function QuickLinkCards({ items = [] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((item, index) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.page}
            to={createPageUrl(item.page)}
            className="group aspect-square flex flex-col items-center justify-center gap-3 rounded-2xl bg-white border border-slate-200/80 shadow-sm p-3 text-center transition-all duration-200 hover:shadow-md hover:border-[#F7B602]/60 active:scale-[0.97]"
          >
            <div
              className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${tints[index % tints.length]}`}
            >
              <Icon className="w-6 h-6" strokeWidth={2} />
            </div>
            <span className="text-[11px] sm:text-xs font-semibold text-[#071739] leading-tight px-1">
              {item.name}
            </span>
          </Link>
        );
      })}
    </div>
  );
}