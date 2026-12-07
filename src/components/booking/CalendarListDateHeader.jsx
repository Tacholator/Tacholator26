import React from 'react';
import moment from 'moment';
import { Badge } from '@/components/ui/badge';

export default function CalendarListDateHeader({ startMoment }) {
  return (
    <div className="flex items-center gap-3 pt-2 pb-1">
      <div className="flex flex-col items-center justify-center min-w-[48px]">
        <span className="text-xs font-bold uppercase text-[#F7B602]">{startMoment.format('ddd')}</span>
        <span className="text-xl font-bold text-[#071739]">{startMoment.format('DD')}</span>
      </div>
      <div className="flex-1 h-px bg-gradient-to-r from-slate-200 to-transparent" />
      <span className="text-xs font-medium text-slate-400 uppercase">{startMoment.format('MMMM YYYY')}</span>
      {startMoment.isSame(moment(), 'day') && <Badge className="bg-[#F7B602] text-[#071739] text-xs">Today</Badge>}
    </div>
  );
}