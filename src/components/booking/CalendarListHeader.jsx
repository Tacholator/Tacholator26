import React from 'react';
import moment from 'moment';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function CalendarListHeader({ currentDate, viewMode, availableOnly, count, totalCount, onDateChange }) {
  return (
    <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => onDateChange(prev => prev.clone().subtract(1, 'month'))}>
          <ChevronLeft className="w-4 h-4" />
        </Button>
        <div className="text-center min-w-fit px-2">
          <h3 className="text-lg font-semibold text-slate-800 capitalize leading-tight">{currentDate.format('MMMM')}</h3>
          <span className="text-xs text-slate-400 capitalize">{viewMode}{availableOnly ? ' — Available Only' : ' — All Bookings'}</span>
        </div>
        <Button variant="outline" size="icon" onClick={() => onDateChange(prev => prev.clone().add(1, 'month'))}>
          <ChevronRight className="w-4 h-4" />
        </Button>
        <Button variant="outline" size="sm" onClick={() => onDateChange(moment())} className="ml-1">Today</Button>
      </div>
      <span className="text-sm text-slate-500">{count} booking{totalCount !== 1 ? 's' : ''}</span>
    </div>
  );
}