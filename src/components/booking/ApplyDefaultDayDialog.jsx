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
import ApplyDefaultDayDatePicker from '@/components/booking/ApplyDefaultDayDatePicker';

const buildSlotsForDate = (defaultDay, date) => {
  if (!defaultDay || !date) return [];
  return generateDefaultDaySlots({
    date,
    startTime: defaultDay.startTime,
    durationMinutes: defaultDay.durationMinutes,
    lessonCount: defaultDay.lessonCount,
    gapMinutes: defaultDay.gapMinutes,
    lunchEnabled: defaultDay.lunchEnabled,
    lunchStart: defaultDay.lunchStart,
    lunchDurationMinutes: defaultDay.lunchDurationMinutes,
    finishTime: defaultDay.finishTime
  });
};

export default function ApplyDefaultDayDialog({ open, onOpenChange, defaultDay, instructorId, slotInstances = [], bookings = [], initialDate }) {
  const [mode, setMode] = useState('single');
  const [date, setDate] = useState(initialDate || moment().format('YYYY-MM-DD'));
  const [selectedDates, setSelectedDates] = useState([]);
  const [month, setMonth] = useState(moment(initialDate || undefined).startOf('month'));
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    const base = initialDate || moment().format('YYYY-MM-DD');
    setMode('single');
    setDate(base);
    setSelectedDates(initialDate ? [initialDate] : []);
    setMonth(moment(base).startOf('month'));
  }, [open, initialDate]);

  const targetDates = useMemo(() => {
    if (mode === 'single') return [date];
    return [...selectedDates].sort();
  }, [mode, date, selectedDates]);

  const previewDate = mode === 'single' ? date : (selectedDates[0] || date);

  const slots = useMemo(() => buildSlotsForDate(defaultDay, previewDate), [defaultDay, previewDate]);

  const lunchEnd = defaultDay?.lunchEnabled && defaultDay?.lunchStart
    ? moment(`2000-01-01 ${defaultDay.lunchStart}`, 'YYYY-MM-DD HH:mm').add(defaultDay.lunchDurationMinutes || 0, 'minutes').format('HH:mm')
    : null;

  const handleModeChange = (next) => {
    if (next === mode) return;
    if (next === 'multiple' && selectedDates.length === 0) setSelectedDates([date]);
    if (next === 'single' && selectedDates.length > 0) setDate(selectedDates[0]);
    setMode(next);
  };

  const toggleDate = (key) => {
    setSelectedDates(prev => prev.includes(key) ? prev.filter(d => d !== key) : [...prev, key]);
  };

  const applyMutation = useMutation({
    mutationFn: async () => {
      const daysWithSlots = targetDates
        .map(d => ({ date: d, slots: buildSlotsForDate(defaultDay, d) }))
        .filter(d => d.slots.length > 0);

      if (daysWithSlots.length === 0) throw new Error('No lessons fit in the selected days.');

      for (const day of daysWithSlots) {
        const clashingSlot = slotInstances.find(si => day.slots.some(s =>
          moment(s.startAtUtc).isBefore(moment(si.endAtUtc)) &&
          moment(s.endAtUtc).isAfter(moment(si.startAtUtc))
        ));
        if (clashingSlot) {
          throw new Error(`${moment(day.date).format('ddd D MMM')} overlaps an existing slot at ${moment(clashingSlot.startAtUtc).local().format('HH:mm')}.`);
        }

        const clashingBooking = bookings.find(b => {
          if (!['confirmed', 'in_progress', 'completed'].includes(b.status)) return false;
          return day.slots.some(s =>
            moment(s.startAtUtc).isBefore(moment(b.endAtUtc)) &&
            moment(s.endAtUtc).isAfter(moment(b.startAtUtc))
          );
        });
        if (clashingBooking) {
          throw new Error(`${moment(day.date).format('ddd D MMM')} overlaps a lesson at ${moment(clashingBooking.startAtUtc).local().format('HH:mm')}.`);
        }
      }

      const newSlots = daysWithSlots.flatMap(day => day.slots.map(s => ({
        instructorId,
        startAtUtc: s.startAtUtc,
        endAtUtc: s.endAtUtc,
        status: 'available'
      })));

      await base44.entities.BookableSlotInstance.bulkCreate(newSlots);

      return { count: newSlots.length, days: daysWithSlots.length, firstDate: daysWithSlots[0].date };
    },
    onSuccess: ({ count, days, firstDate }) => {
      queryClient.invalidateQueries(['slotInstances']);
      toast({
        title: `${count} ${count === 1 ? 'slot' : 'slots'} added`,
        description: days > 1
          ? `${days} days now have your default day.`
          : `${moment(firstDate).format('ddd D MMM')} now has your default day.`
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
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => handleModeChange('single')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${mode === 'single' ? 'bg-white text-[#071739] shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                Single day
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('multiple')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${mode === 'multiple' ? 'bg-white text-[#071739] shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
              >
                Multiple days
              </button>
            </div>

            {mode === 'single' ? (
              initialDate ? (
                <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Applying to</span>
                  <span className="text-sm font-semibold text-slate-800">{moment(date).format('dddd D MMMM YYYY')}</span>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label>Apply to day</Label>
                  <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </div>
              )
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Select days</Label>
                  <span className="text-xs font-semibold text-slate-500">
                    {selectedDates.length} {selectedDates.length === 1 ? 'day' : 'days'} selected
                  </span>
                </div>
                <ApplyDefaultDayDatePicker
                  month={month}
                  onMonthChange={setMonth}
                  selectedDates={selectedDates}
                  onToggleDate={toggleDate}
                />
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
            disabled={slots.length === 0 || (mode === 'multiple' && targetDates.length === 0) || applyMutation.isPending}
            className="bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
          >
            {applyMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            {mode === 'single'
              ? 'Apply to this day'
              : `Apply to ${selectedDates.length} ${selectedDates.length === 1 ? 'day' : 'days'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}