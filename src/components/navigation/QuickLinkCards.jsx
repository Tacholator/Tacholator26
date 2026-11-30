import React from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';

const themes = [
  { card: 'bg-gradient-to-br from-amber-50 to-amber-100 border-amber-200', icon: 'text-amber-600' },
  { card: 'bg-gradient-to-br from-blue-50 to-blue-100 border-blue-200', icon: 'text-blue-600' },
  { card: 'bg-gradient-to-br from-emerald-50 to-emerald-100 border-emerald-200', icon: 'text-emerald-600' },
  { card: 'bg-gradient-to-br from-violet-50 to-violet-100 border-violet-200', icon: 'text-violet-600' },
  { card: 'bg-gradient-to-br from-rose-50 to-rose-100 border-rose-200', icon: 'text-rose-600' },
  { card: 'bg-gradient-to-br from-teal-50 to-teal-100 border-teal-200', icon: 'text-teal-600' },
  { card: 'bg-gradient-to-br from-sky-50 to-sky-100 border-sky-200', icon: 'text-sky-600' },
  { card: 'bg-gradient-to-br from-indigo-50 to-indigo-100 border-indigo-200', icon: 'text-indigo-600' },
  { card: 'bg-gradient-to-br from-orange-50 to-orange-100 border-orange-200', icon: 'text-orange-600' },
  { card: 'bg-gradient-to-br from-fuchsia-50 to-fuchsia-100 border-fuchsia-200', icon: 'text-fuchsia-600' },
  { card: 'bg-gradient-to-br from-lime-50 to-lime-100 border-lime-200', icon: 'text-lime-700' },
  { card: 'bg-gradient-to-br from-cyan-50 to-cyan-100 border-cyan-200', icon: 'text-cyan-600' }
];

export default function QuickLinkCards({ items = [] }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((item, index) => {
        const Icon = item.icon;
        const theme = themes[index % themes.length];
        return (
          <Link
            key={item.page}
            to={createPageUrl(item.page)}
            className={`group aspect-square flex flex-col items-center justify-center gap-3 rounded-2xl border shadow-sm p-3 text-center transition-all duration-200 hover:shadow-md active:scale-[0.97] ${theme.card}`}
          >
            <div className="w-12 h-12 rounded-xl bg-white/80 flex items-center justify-center shrink-0 shadow-sm">
              <Icon className={`w-6 h-6 ${theme.icon}`} strokeWidth={2} />
            </div>
            <span className="text-[11px] sm:text-xs font-semibold text-slate-800 leading-tight px-1">
              {item.name}
            </span>
          </Link>
        );
      })}
    </div>
  );
}