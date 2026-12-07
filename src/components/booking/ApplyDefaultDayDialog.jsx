import React, { useEffect, useMemo, useState } from 'react';
import moment from 'moment';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, Wand2 } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { generateDefaultDaySlots } from '@/lib/defaultDay';
import DefaultDayPreview from '@/components/booking/DefaultDayPreview';

export default function ApplyDefaultDayDialog({ open, onOpenChange, defaultDay, instructorId, slotInstances = [], bookings = [], initialDate }) {
  const [date, setDate] = useState(initialDate || moment().format('YYYY-MM-DD'));
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    if (open && initialDate) setDate(initialDate);
  }, [open, initialDate]);

  const slots = useMemo(() => {
    if (!defaultDay) return [];
    return generateDefaultDaySlots({
      date: date || moment().format('YYYY-MM-DD'),
      startTime: defaultDay.startTime,
      durationMinutes: defaultDay.durationMinutes,
      lessonCount: defaultDay.lessonCount,
      gapMinutes: defaultDay.gapMinutes,
      lunchEnabled: defaultDay.lunchEnabled,
      lunchStart: defaultDay.lunchStart,
      lunchDurationMinutes: defaultDay.lunchDurationMinutes,
      finishTime: defaultDay.finishTime
    });
  }, [defaultDay, date]);

  const lunchEnd = defaultDay?.lunchEnabled && defaultDay?.lunchStart
    ? moment(`2000-01-01 ${defaultDay.lunchStart}`, 'YYYY-MM-DD HH:mm').add(defaultDay.lunchDurationMinutes || 0, 'minutes').format('HH:mm')
    : null;

  const applyMutation = useMutation({
    mutationFn: async () => {
      const clashingSlot = slotInstances.find(si => slots.some(s =>
        moment(s.startAtUtc).isBefore(moment(si.endAtUtc)) &&
        moment(s.endAtUtc).isAfter(moment(si.startAtUtc))
      ));
      if (clashingSlot) {
        throw new Error(`This day overlaps an existing slot at ${moment(clashingSlot.startAtUtc).local().format('HH:mm')}.`);
      }

      const clashingBooking = bookings.find(b => {
        if (!['confirmed', 'in_progress', 'completed'].includes(b.status)) return false;
        return slots.some(s =>
          moment(s.startAtUtc).isBefore(moment(b.endAtUtc)) &&
          moment(s.endAtUtc).isAfter(moment(b.startAtUtc))
        );
      });
      if (clashingBooking) {
        throw new Error(`This day overlaps a lesson at ${moment(clashingBooking.startAtUtc).local().format('HH:mm')}.`);
      }

      await base44.entities.BookableSlotInstance.bulkCreate(slots.map(s => ({
        instructorId,
        startAtUtc: s.startAtUtc,
        endAtUtc: s.endAtUtc,
        status: 'available'
      })));

      return slots.length;
    },
    onSuccess: (count) => {
      queryClient.invalidateQueries(['slotInstances']);
      toast({
        title: `${count} ${count === 1 ? 'slot' : 'slots'} added`,
        description: moment(date).format('ddd D MMM') + ' now has your default day.'
      });
      onOpenChange(false);
    },
    onError: (error) => {
      toast({ title: 'Could not apply default day', description: error.message, variant: 'destructive' });
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Apply default day</DialogTitle>
        </DialogHeader>

        {!defaultDay ? (
          <p className="text-sm text-slate-500">
            You have not saved a default day yet. Create one first, then come back to apply it.
          </p>
        ) : (
          <div className="space-y-4">
            {initialDate ? (
              <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Applying to</span>
                <span className="text-sm font-semibold text-slate-800">{moment(date).format('dddd D MMMM YYYY')}</span>
              </div>
            ) : (
              <div className="space-y-2">
                <Label>Apply to day</Label>
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            )}

            <DefaultDayPreview
              slots={slots}
              requestedCount={defaultDay.lessonCount}
              lunchEnabled={defaultDay.lunchEnabled}
              lunchStart={defaultDay.lunchStart}
              lunchEnd={lunchEnd}
              gapMinutes={defaultDay.gapMinutes}
            />
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => applyMutation.mutate()}
            disabled={slots.length === 0 || applyMutation.isPending}
            className="bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
          >
            {applyMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            Apply to this day
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}