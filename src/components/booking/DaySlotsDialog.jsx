import React from 'react';
import moment from 'moment';
import { Link } from 'react-router-dom';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { CalendarDays, Clock, Plus, Wand2 } from 'lucide-react';

const STATUS_STYLES = {
  available: 'bg-emerald-100 text-emerald-700',
  reserved_pending: 'bg-amber-100 text-amber-700',
  confirmed: 'bg-blue-100 text-blue-700',
  blocked: 'bg-slate-200 text-slate-600'
};

const STATUS_LABELS = {
  available: 'Available',
  reserved_pending: 'Reserved',
  confirmed: 'Booked',
  blocked: 'Blocked'
};

export default function DaySlotsDialog({
  open,
  onOpenChange,
  date,
  slots = [],
  defaultDay,
  onApplyDefaultDay,
  onCreateCustom
}) {
  const dayLabel = date ? moment(date).format('dddd D MMMM') : '';
  const availableCount = slots.filter(slot => slot.status === 'available').length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{dayLabel}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-xs text-slate-500">
            {slots.length === 0
              ? 'No slots published for this day yet.'
              : `${slots.length} slot${slots.length === 1 ? '' : 's'} · ${availableCount} available`}
          </p>

          {slots.length > 0 && (
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {slots.map(slot => (
                <div key={slot.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2">
                  <div className="flex items-center gap-2 text-sm text-slate-700">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    {moment(slot.startAtUtc).local().format('HH:mm')} - {moment(slot.endAtUtc).local().format('HH:mm')}
                  </div>
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${STATUS_STYLES[slot.status] || 'bg-slate-100 text-slate-600'}`}>
                    {STATUS_LABELS[slot.status] || slot.status}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Add slots to this day</p>
            <p className="text-xs text-slate-600">
              {defaultDay
                ? `Your default day: ${defaultDay.startTime} to ${defaultDay.finishTime}, ${defaultDay.lessonCount} × ${defaultDay.durationMinutes} min`
                : 'You have not saved a default day yet.'}
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              {defaultDay ? (
                <Button
                  onClick={onApplyDefaultDay}
                  className="flex-1 bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
                >
                  <Wand2 className="w-4 h-4" />
                  Apply default day
                </Button>
              ) : (
                <Link to="/CreateDefaultDay" className="flex-1">
                  <Button variant="outline" className="w-full gap-2">
                    <CalendarDays className="w-4 h-4" />
                    Create a default day
                  </Button>
                </Link>
              )}
              <Button variant="outline" onClick={onCreateCustom} className="flex-1 gap-2">
                <Plus className="w-4 h-4" />
                Custom slot
              </Button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}