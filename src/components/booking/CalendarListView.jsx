import React from 'react';
import moment from 'moment';
import { CalendarCheck } from 'lucide-react';
import CalendarListHeader from '@/components/booking/CalendarListHeader';
import CalendarListItem from '@/components/booking/CalendarListItem';

export default function CalendarListView({ entries, pupilMap, availableOnly, currentDate, viewMode, onDateChange, onSelect }) {
  const visibleEntries = availableOnly ? entries.filter(entry => entry.isSlot) : entries;
  return (
    <div className="bg-white rounded-2xl shadow-sm border p-4">
      <CalendarListHeader
        currentDate={currentDate}
        viewMode={viewMode}
        availableOnly={availableOnly}
        count={visibleEntries.length}
        totalCount={entries.length}
        onDateChange={onDateChange}
      />
      {visibleEntries.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <CalendarCheck className="w-10 h-10 text-slate-300 mb-3" />
          <p className="text-sm font-medium text-slate-500">No available slots found</p>
          <p className="text-xs text-slate-400 mt-1">Available slots for this {viewMode} will appear here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleEntries.map((booking, index) => (
            <CalendarListItem
              key={booking.id}
              booking={booking}
              pupil={pupilMap[booking.pupilId]}
              showDateHeader={index === 0 || !moment(visibleEntries[index - 1].startAtUtc).local().isSame(moment(booking.startAtUtc).local(), 'day')}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}