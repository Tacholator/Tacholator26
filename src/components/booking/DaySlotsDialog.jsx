import React, { useState } from 'react';
import moment from 'moment';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { CalendarDays, Clock, Loader2, Plus, Trash2 } from 'lucide-react';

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
  bookings = [],
  onAddSlot,
  onApplyDefaultDay,
  onDeleteSlots,
  isDeleting = false
}) {
  const [confirmTarget, setConfirmTarget] = useState(null);
  const dayLabel = date ? moment(date).format('dddd D MMMM') : '';
  const availableCount = slots.filter(slot => slot.status === 'available').length;
  const deletableSlots = slots.filter(slot => slot.status === 'available');
  const deletingAll = confirmTarget === 'all';
  const hasDayActivity = slots.length > 0 || bookings.length > 0;

  const confirmDelete = () => {
    const toDelete = deletingAll ? deletableSlots : [confirmTarget];
    onDeleteSlots(toDelete);
    setConfirmTarget(null);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{dayLabel}</DialogTitle>
          </DialogHeader>

          {!hasDayActivity ? (
            <div className="space-y-2">
              <p className="text-xs text-slate-500">Nothing scheduled for this day yet.</p>
              <Button
                onClick={onApplyDefaultDay}
                variant="outline"
                className="w-full gap-2 border-slate-200"
              >
                <CalendarDays className="w-4 h-4" />
                Apply default day
              </Button>
              <Button
                onClick={onAddSlot}
                className="w-full bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
              >
                <Plus className="w-4 h-4" />
                Create custom
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-slate-500">
                  {slots.length === 0
                    ? `${bookings.length} booking${bookings.length === 1 ? '' : 's'} · no slots published`
                    : `${slots.length} slot${slots.length === 1 ? '' : 's'} · ${availableCount} available`}
                </p>
                {deletableSlots.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setConfirmTarget('all')}
                    className="text-xs font-semibold text-rose-600 hover:text-rose-700"
                  >
                    Delete all
                  </button>
                )}
              </div>

              {slots.length > 0 && (
                <div className="space-y-1.5 max-h-64 overflow-y-auto">
                  {slots.map(slot => (
                    <div key={slot.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2">
                      <div className="flex items-center gap-2 text-sm text-slate-700">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {moment(slot.startAtUtc).local().format('HH:mm')} - {moment(slot.endAtUtc).local().format('HH:mm')}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${STATUS_STYLES[slot.status] || 'bg-slate-100 text-slate-600'}`}>
                          {STATUS_LABELS[slot.status] || slot.status}
                        </span>
                        {slot.status === 'available' && (
                          <button
                            type="button"
                            onClick={() => setConfirmTarget(slot)}
                            aria-label="Delete slot"
                            className="p-1 text-slate-400 hover:text-rose-600 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <Button
                onClick={onAddSlot}
                className="w-full bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
              >
                <Plus className="w-4 h-4" />
                Add slot
              </Button>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirmTarget} onOpenChange={(next) => !next && setConfirmTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deletingAll ? 'Delete all slots' : 'Delete slot'}</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingAll
                ? `Delete all ${deletableSlots.length} available slot${deletableSlots.length === 1 ? '' : 's'} on ${dayLabel}? Slots with a booking are kept.`
                : `Delete the ${moment(confirmTarget?.startAtUtc).local().format('HH:mm')} slot on ${dayLabel}? This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              disabled={isDeleting}
              className="bg-rose-600 hover:bg-rose-700"
            >
              {isDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}