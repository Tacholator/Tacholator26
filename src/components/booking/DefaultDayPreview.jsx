import React from 'react';
import { Clock, Utensils } from 'lucide-react';

export default function DefaultDayPreview({ slots, requestedCount, lunchEnabled, lunchStart, lunchEnd, gapMinutes }) {
  if (slots.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">
        No lessons fit in this day yet. Check your start and finish times.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-700">Your day</p>
        <span className="text-xs font-semibold text-teal-700 bg-teal-50 px-2 py-1 rounded-full">
          {slots.length} {slots.length === 1 ? 'lesson' : 'lessons'}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {slots.map((slot) => (
          <div
            key={slot.start}
            className="rounded-lg border border-teal-100 bg-teal-50 px-2.5 py-2 text-xs font-medium text-teal-800 flex items-center gap-1.5"
          >
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="whitespace-nowrap">{slot.start} – {slot.end}</span>
          </div>
        ))}
      </div>

      {lunchEnabled && lunchStart && lunchEnd && (
        <div className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2">
          <Utensils className="w-3.5 h-3.5 shrink-0" />
          Lunch break {lunchStart} – {lunchEnd}
        </div>
      )}

      {gapMinutes > 0 && (
        <p className="text-xs text-slate-500">
          {gapMinutes} minute gap between lessons for planning and travel
        </p>
      )}

      {slots.length < requestedCount && (
        <p className="text-xs text-amber-600">
          Only {slots.length} of {requestedCount} lessons fit before your finish time.
        </p>
      )}
    </div>
  );
}