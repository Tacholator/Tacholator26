const calendarListStyles = {
  available: { row: 'border-l-amber-400 bg-amber-50 text-amber-700', badge: 'bg-amber-200 text-amber-800' },
  closed: { row: 'border-l-lime-500 bg-lime-50 text-lime-700', badge: 'bg-lime-200 text-lime-800' },
  pending: { row: 'border-l-orange-400 bg-orange-50 text-orange-700', badge: 'bg-orange-200 text-orange-800' },
  reserved_pending_instructor: { row: 'border-l-yellow-400 bg-yellow-50 text-yellow-700', badge: 'bg-yellow-200 text-yellow-800' },
  reserved_pending: { row: 'border-l-yellow-400 bg-yellow-50 text-yellow-700', badge: 'bg-yellow-200 text-yellow-800' },
  confirmed: { row: 'border-l-lime-400 bg-lime-50 text-lime-700', badge: 'bg-lime-200 text-lime-800' },
  in_progress: { row: 'border-l-emerald-400 bg-emerald-50 text-emerald-700', badge: 'bg-emerald-200 text-emerald-800' },
  completed: { row: 'border-l-stone-400 bg-stone-50 text-stone-600', badge: 'bg-stone-200 text-stone-700' },
  cancelled: { row: 'border-l-rose-400 bg-rose-50 text-rose-700', badge: 'bg-rose-200 text-rose-800' },
  cancelled_by_pupil: { row: 'border-l-red-400 bg-red-50 text-red-700', badge: 'bg-red-200 text-red-800' },
  cancelled_late_by_pupil: { row: 'border-l-pink-400 bg-pink-50 text-pink-700', badge: 'bg-pink-200 text-pink-800' },
  declined_by_instructor: { row: 'border-l-rose-500 bg-rose-50 text-rose-800', badge: 'bg-rose-200 text-rose-900' },
  no_show: { row: 'border-l-red-500 bg-red-50 text-red-800', badge: 'bg-red-200 text-red-900' },
  fallback: { row: 'border-l-slate-300 bg-slate-50 text-slate-600', badge: 'bg-slate-200 text-slate-600' },
};

export default calendarListStyles;