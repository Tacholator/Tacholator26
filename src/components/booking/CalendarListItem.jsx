import React from 'react';
import moment from 'moment';
import { Badge } from '@/components/ui/badge';
import CalendarListDateHeader from '@/components/booking/CalendarListDateHeader';
import calendarListStyles from '@/components/booking/calendarListStyles';

export default function CalendarListItem({ booking, pupil, showDateHeader, onSelect }) {
  const startMoment = moment(booking.startAtUtc).local();
  const endMoment = moment(booking.endAtUtc).local();
  const styles = calendarListStyles[booking.status] || calendarListStyles.fallback;
  const statusLabel = booking.status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  return (
    <>
      {showDateHeader && <CalendarListDateHeader startMoment={startMoment} />}
      <div
        onClick={() => onSelect(booking)}
        className={`flex items-center gap-4 p-3 rounded-xl border border-slate-100 border-l-4 ${styles.row} hover:brightness-95 cursor-pointer transition-all`}
      >
        <div className="flex flex-col items-center justify-center min-w-[56px]">
          <span className="text-lg font-bold opacity-80">{startMoment.format('DD')}</span>
          <span className="text-xs opacity-60 uppercase">{startMoment.format('MMM')}</span>
        </div>
        <div className="w-px h-10 bg-current opacity-20" />
        <div className="flex flex-col items-center justify-center min-w-[55px]">
          <span className="text-sm font-bold opacity-90">{startMoment.format('HH:mm')}</span>
          <span className="text-xs opacity-60">{endMoment.format('HH:mm')}</span>
        </div>
        <div className="w-px h-10 bg-current opacity-20" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium truncate">
              {booking.isClosed ? 'Calendar Closed' : booking.isSlot ? 'Available Slot' : pupil ? `${pupil.firstName} ${pupil.lastName}` : 'Unknown pupil'}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-1">
            {booking.durationHours && <span className="text-xs opacity-70">{Math.round(booking.durationHours * 10) / 10}h</span>}
            {!booking.isSlot && booking.pickupLocation && <span className="text-xs opacity-70 truncate">{booking.pickupLocation}</span>}
          </div>
        </div>
        <Badge className={`shrink-0 text-xs ${styles.badge}`}>{statusLabel}</Badge>
      </div>
    </>
  );
}