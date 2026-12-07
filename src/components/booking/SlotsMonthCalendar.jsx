import React, { useMemo, useState } from 'react';
import moment from 'moment';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function SlotsMonthCalendar({ counts = {}, selectedDate, onSelectDay }) {
  const [month, setMonth] = useState(moment().startOf('month'));

  const weeks = useMemo(() => {
    const start = month.clone().startOf('isoWeek');
    const end = month.clone().endOf('month').endOf('isoWeek');
    const rows = [];
    const cursor = start.clone();
    while (cursor.isSameOrBefore(end, 'day')) {
      const week = [];
      for (let i = 0; i < 7; i += 1) {
        week.push(cursor.clone());
        cursor.add(1, 'day');
      }
      rows.push(week);
    }
    return rows;
  }, [month]);

  const todayKey = moment().format('YYYY-MM-DD');

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <div>
          <p className="text-sm font-semibold text-slate-800">{month.format('MMMM YYYY')}</p>
          <p className="text-xs text-slate-500">Tap a day to add or review its slots</p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMonth(month.clone().subtract(1, 'month'))}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setMonth(month.clone().add(1, 'month'))}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 mb-1">
        {WEEKDAYS.map(day => (
          <div key={day} className="text-center text-[11px] font-semibold uppercase tracking-wide text-slate-400 py-1">
            {day}
          </div>
        ))}
      </div>

      <div className="space-y-1">
        {weeks.map((week, weekIndex) => (
          <div key={weekIndex} className="grid grid-cols-7 gap-1">
            {week.map(day => {
              const key = day.format('YYYY-MM-DD');
              const inMonth = day.month() === month.month();
              const count = counts[key] || 0;
              const isToday = key === todayKey;
              const isSelected = key === selectedDate;

              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSelectDay(key)}
                  className={`relative flex flex-col items-center justify-center rounded-xl py-2 transition-colors ${
                    isSelected
                      ? 'bg-[#071739] text-white'
                      : inMonth
                        ? 'bg-white text-slate-700 hover:bg-slate-50'
                        : 'text-slate-300 hover:bg-slate-50'
                  } ${isToday && !isSelected ? 'ring-1 ring-[#F7B602]' : ''}`}
                >
                  <span className="text-sm font-medium leading-none">{day.date()}</span>
                  {count > 0 ? (
                    <span className={`mt-1 text-[10px] font-bold leading-none px-1.5 py-0.5 rounded-full ${
                      isSelected ? 'bg-[#F7B602] text-[#071739]' : 'bg-emerald-100 text-emerald-700'
                    }`}>
                      {count}
                    </span>
                  ) : (
                    <span className="mt-1 h-[14px]" />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
        <span className="w-2 h-2 rounded-full bg-emerald-400" />
        Numbers show slots pupils can still book
      </p>
    </div>
  );
}