import React from 'react';
import moment from 'moment';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

export default function ApplyDefaultDayDatePicker({ month, onMonthChange, selectedDates = [], onToggleDate }) {
  const gridStart = month.clone().startOf('month').startOf('isoWeek');
  const days = Array.from({ length: 42 }, (_, i) => gridStart.clone().add(i, 'days'));
  const selectedSet = new Set(selectedDates);

  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="flex items-center justify-between mb-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => onMonthChange(month.clone().subtract(1, 'month'))}
        >
          <ChevronLeft className="w-4 h-4" />
        </Button>
        <span className="text-sm font-semibold text-slate-800">{month.format('MMMM YYYY')}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={() => onMonthChange(month.clone().add(1, 'month'))}
        >
          <ChevronRight className="w-4 h-4" />
        </Button>
      </div>

      <div className="grid grid-cols-7 gap-1 mb-1">
        {WEEKDAYS.map((d, i) => (
          <div key={i} className="text-[10px] font-semibold uppercase text-center text-slate-400">{d}</div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {days.map(day => {
          const key = day.format('YYYY-MM-DD');
          const isSelected = selectedSet.has(key);
          const inMonth = day.month() === month.month();
          return (
            <button
              key={key}
              type="button"
              onClick={() => onToggleDate(key)}
              className={`h-8 rounded-md text-xs font-semibold transition-colors ${
                isSelected
                  ? 'bg-[#F7B602] text-[#071739]'
                  : inMonth
                    ? 'text-slate-700 hover:bg-slate-100'
                    : 'text-slate-300 hover:bg-slate-50'
              } ${day.isSame(moment(), 'day') && !isSelected ? 'ring-1 ring-[#F7B602]' : ''}`}
            >
              {day.date()}
            </button>
          );
        })}
      </div>
    </div>
  );
}