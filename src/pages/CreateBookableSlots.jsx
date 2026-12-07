import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import moment from 'moment';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TimePicker } from '@/components/ui/TimePicker';
import { ArrowLeft, CalendarDays, CalendarPlus, Loader2, Lock, Zap } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { useInstructorSubscription } from '@/hooks/useInstructorSubscription';
import SlotsMonthCalendar from '@/components/booking/SlotsMonthCalendar';
import DaySlotsDialog from '@/components/booking/DaySlotsDialog';
import ApplyDefaultDayDialog from '@/components/booking/ApplyDefaultDayDialog';
import CreateBookableSlotModal from '@/components/booking/CreateBookableSlotModal';

const DAYS = [
  { value: 'mon', label: 'Mon' },
  { value: 'tue', label: 'Tue' },
  { value: 'wed', label: 'Wed' },
  { value: 'thu', label: 'Thu' },
  { value: 'fri', label: 'Fri' },
  { value: 'sat', label: 'Sat' },
  { value: 'sun', label: 'Sun' }
];

const DURATION_OPTIONS = [
  { value: 30, label: '30 minutes' },
  { value: 60, label: '1 hour' },
  { value: 90, label: '1.5 hours' },
  { value: 120, label: '2 hours' },
  { value: 180, label: '3 hours' },
  { value: 240, label: '4 hours' }
];

const snapTo15 = (t) => {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return t;
  const [h, m] = t.split(':').map(Number);
  let hour = h;
  let min = Math.round(m / 15) * 15;
  if (min === 60) { min = 0; hour = (hour + 1) % 24; }
  return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
};

const initialStart = (() => {
  const now = moment();
  now.minutes(Math.floor(now.minutes() / 15) * 15);
  now.seconds(0);
  now.milliseconds(0);
  return now;
})();

export default function CreateBookableSlots() {
  const [startDate, setStartDate] = useState(initialStart.format('YYYY-MM-DD'));
  const [startTime, setStartTimeRaw] = useState(initialStart.format('HH:mm'));
  const setStartTime = (t) => setStartTimeRaw(snapTo15(t));
  const [lessonDuration, setLessonDuration] = useState(60);
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [selectedDays, setSelectedDays] = useState([initialStart.format('ddd').toLowerCase()]);
  const [stopDate, setStopDate] = useState('');
  const [selectedDate, setSelectedDate] = useState(null);
  const [showDayDialog, setShowDayDialog] = useState(false);
  const [showApplyDefaultDay, setShowApplyDefaultDay] = useState(false);
  const [showNewSlotModal, setShowNewSlotModal] = useState(false);
  const [newSlotDateTime, setNewSlotDateTime] = useState(null);

  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: user } = useQuery({
    queryKey: ['currentUser'],
    queryFn: () => base44.auth.me()
  });

  const { hasValidSub } = useInstructorSubscription(user?.id);

  const { data: slotInstances = [] } = useQuery({
    queryKey: ['slotInstances', user?.id],
    queryFn: () => base44.entities.BookableSlotInstance.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const { data: allBookings = [] } = useQuery({
    queryKey: ['lessonBookings', user?.id],
    queryFn: () => base44.entities.LessonBooking.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const bookings = allBookings.filter(b => !b.isDeleted);

  const { data: defaultDays = [] } = useQuery({
    queryKey: ['defaultDay', user?.id],
    queryFn: () => base44.entities.DefaultDay.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const defaultDay = defaultDays[0];

  const availableCounts = useMemo(() => {
    const counts = {};
    slotInstances.forEach(slot => {
      if (slot.status !== 'available') return;
      const key = moment(slot.startAtUtc).local().format('YYYY-MM-DD');
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }, [slotInstances]);

  const slotsForSelectedDate = useMemo(() => {
    if (!selectedDate) return [];
    return slotInstances
      .filter(slot => moment(slot.startAtUtc).local().format('YYYY-MM-DD') === selectedDate)
      .sort((a, b) => moment(a.startAtUtc).valueOf() - moment(b.startAtUtc).valueOf());
  }, [slotInstances, selectedDate]);

  const createSlotsMutation = useMutation({
    mutationFn: async (slotData) => {
      const findOverlap = (start, end) => {
        const clashingSlot = slotInstances.find(si => {
          const sStart = moment(si.startAtUtc);
          const sEnd = moment(si.endAtUtc);
          return start.isBefore(sEnd) && end.isAfter(sStart);
        });
        if (clashingSlot) {
          return `This time overlaps an existing slot at ${moment(clashingSlot.startAtUtc).local().format('HH:mm')}.`;
        }
        const clashingBooking = bookings.find(b => {
          if (!['confirmed', 'in_progress', 'completed'].includes(b.status)) return false;
          const bStart = moment(b.startAtUtc);
          const bEnd = moment(b.endAtUtc);
          return start.isBefore(bEnd) && end.isAfter(bStart);
        });
        if (clashingBooking) {
          return `This time overlaps an existing lesson at ${moment(clashingBooking.startAtUtc).local().format('HH:mm')}.`;
        }
        return null;
      };

      if (!slotData.repeatWeekly) {
        const startDateTime = moment(`${slotData.startDate} ${slotData.startTime}`, 'YYYY-MM-DD HH:mm');
        const endDateTime = startDateTime.clone().add(slotData.duration, 'minutes');

        const overlapError = findOverlap(startDateTime, endDateTime);
        if (overlapError) throw new Error(overlapError);

        await base44.entities.BookableSlotInstance.create({
          instructorId: user.id,
          startAtUtc: startDateTime.utc().format(),
          endAtUtc: endDateTime.utc().format(),
          status: 'available'
        });
        return 1;
      }

      const endTime = moment(`${slotData.startDate} ${slotData.startTime}`, 'YYYY-MM-DD HH:mm')
        .add(slotData.duration, 'minutes')
        .format('HH:mm');

      const templates = await Promise.all(slotData.selectedDays.map(day =>
        base44.entities.BookableSlotTemplate.create({
          instructorId: user.id,
          dayOfWeek: day,
          startTimeLocal: slotData.startTime,
          endTimeLocal: endTime,
          recurrence: 'weekly',
          interval: 1,
          startDate: slotData.startDate,
          endDate: slotData.stopDate,
          isActive: true
        })
      ));

      const windowStart = moment(slotData.startDate);
      const windowEnd = moment().add(12, 'weeks');
      let created = 0;

      for (const template of templates) {
        const dayIndex = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(template.dayOfWeek);
        const currentDate = moment(template.startDate);

        while (currentDate.day() !== dayIndex) {
          currentDate.add(1, 'day');
        }

        while (
          currentDate.isSameOrBefore(windowEnd) &&
          (!template.endDate || currentDate.isSameOrBefore(moment(template.endDate)))
        ) {
          const startDateTime = moment(`${currentDate.format('YYYY-MM-DD')} ${template.startTimeLocal}`, 'YYYY-MM-DD HH:mm');
          const endDateTime = moment(`${currentDate.format('YYYY-MM-DD')} ${template.endTimeLocal}`, 'YYYY-MM-DD HH:mm');

          const overlapError = findOverlap(startDateTime, endDateTime);
          if (overlapError) {
            throw new Error(`${overlapError} (on ${currentDate.format('D MMM')})`);
          }

          if (currentDate.isSameOrAfter(windowStart)) {
            await base44.entities.BookableSlotInstance.create({
              instructorId: user.id,
              sourceTemplateId: template.id,
              startAtUtc: startDateTime.utc().format(),
              endAtUtc: endDateTime.utc().format(),
              status: 'available'
            });
            created += 1;
          }

          currentDate.add(1, 'week');
        }
      }

      return created;
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries(['slotInstances']);
      queryClient.invalidateQueries(['slotTemplates']);
      toast({
        title: created === 1 ? 'Slot published' : `${created} slots published`,
        description: 'Pupils can now book these times.'
      });
    },
    onError: (error) => {
      toast({ title: 'Slot not created', description: error.message, variant: 'destructive' });
    }
  });

  const handleDayToggle = (day) => {
    setSelectedDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
    );
  };

  const handleSelectDay = (dateStr) => {
    setSelectedDate(dateStr);
    setShowDayDialog(true);
  };

  const handleApplyDefaultDay = () => {
    setShowDayDialog(false);
    setShowApplyDefaultDay(true);
  };

  const handleCreateCustom = () => {
    setNewSlotDateTime(`${selectedDate} 09:00`);
    setShowDayDialog(false);
    setShowNewSlotModal(true);
  };

  const handleSaveCustomSlot = (data) => {
    const duration = moment(data.endTime, 'HH:mm').diff(moment(data.startTime, 'HH:mm'), 'minutes');
    createSlotsMutation.mutate({
      startDate: data.startDate,
      startTime: data.startTime,
      duration: duration > 0 ? duration : lessonDuration,
      repeatWeekly: data.repeatWeekly,
      selectedDays: data.selectedDays,
      stopDate: data.stopDate
    }, {
      onSuccess: () => setShowNewSlotModal(false)
    });
  };

  const canPublish = !!startDate
    && !!startTime
    && !!lessonDuration
    && (!repeatWeekly || selectedDays.length > 0);

  const handlePublish = () => {
    if (!canPublish) return;
    createSlotsMutation.mutate({
      startDate,
      startTime,
      duration: lessonDuration,
      repeatWeekly,
      selectedDays,
      stopDate: stopDate || null
    });
  };

  const endTimeLabel = moment(`${startDate} ${startTime}`, 'YYYY-MM-DD HH:mm')
    .add(lessonDuration, 'minutes')
    .format('HH:mm');

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-teal-50/30 p-4 lg:p-8 pb-24 lg:pb-8">
      <div className="max-w-2xl mx-auto">
        <Link
          to="/Calendar"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-[#071739] transition-colors mb-4"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Calendar
        </Link>

        <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl lg:text-3xl font-bold text-slate-800">Create Bookable Slots</h1>
            <p className="text-sm text-slate-500 mt-1">Publish lesson times that pupils can book</p>
          </div>
          <Link
            to="/CreateDefaultDay"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-[#071739] shadow-sm hover:border-teal-300 hover:text-teal-700 transition-colors shrink-0"
          >
            <CalendarDays className="w-4 h-4" />
            Create a default day
          </Link>
        </div>

        {!hasValidSub && (
          <div className="mb-4 bg-amber-50 border border-amber-200 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <Lock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="text-amber-800 text-xs font-medium">To create bookable slots, select a plan.</p>
            </div>
            <Link to="/InstructorSubscription">
              <button className="flex items-center gap-1.5 bg-[#F7B602] hover:bg-[#d99f02] text-[#071739] font-semibold text-xs px-3 py-1.5 rounded-lg transition-colors shrink-0">
                <Zap className="w-3.5 h-3.5" />
                Start Free Trial
              </button>
            </Link>
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 mb-4">
          <SlotsMonthCalendar
            counts={availableCounts}
            selectedDate={selectedDate}
            onSelectDay={handleSelectDay}
          />
        </div>

        <div id="slot-form" className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 space-y-5">
          <div className="space-y-2">
            <Label>Start date</Label>
            <Input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Start time</Label>
              <TimePicker
                value={startTime}
                onChange={setStartTime}
                placeholder="Select time"
              />
            </div>
            <div className="space-y-2">
              <Label>Duration</Label>
              <Select value={String(lessonDuration)} onValueChange={(v) => setLessonDuration(Number(v))}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select duration" />
                </SelectTrigger>
                <SelectContent>
                  {DURATION_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={String(opt.value)}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Slot runs {startTime} to {endTimeLabel}
          </p>

          <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
            <Switch checked={repeatWeekly} onCheckedChange={setRepeatWeekly} />
            <Label className="font-medium">Repeat weekly</Label>
          </div>

          {repeatWeekly && (
            <>
              <div className="space-y-2">
                <Label>Repeat on</Label>
                <div className="flex flex-wrap gap-2">
                  {DAYS.map(day => (
                    <button
                      key={day.value}
                      type="button"
                      onClick={() => handleDayToggle(day.value)}
                      className={`px-3 py-2 rounded-lg border-2 text-sm font-medium transition-colors ${
                        selectedDays.includes(day.value)
                          ? 'border-teal-600 bg-teal-50 text-teal-700'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      {day.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label>Stop date (optional)</Label>
                <Input
                  type="date"
                  value={stopDate}
                  onChange={(e) => setStopDate(e.target.value)}
                />
              </div>
            </>
          )}

          <Button
            onClick={handlePublish}
            disabled={!canPublish || createSlotsMutation.isPending}
            className="w-full bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
          >
            {createSlotsMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CalendarPlus className="w-4 h-4" />
            )}
            {repeatWeekly ? 'Publish Slots' : 'Publish Slot'}
          </Button>
        </div>
      </div>

      <DaySlotsDialog
        open={showDayDialog}
        onOpenChange={setShowDayDialog}
        date={selectedDate}
        slots={slotsForSelectedDate}
        defaultDay={defaultDay}
        onApplyDefaultDay={handleApplyDefaultDay}
        onCreateCustom={handleCreateCustom}
      />

      <ApplyDefaultDayDialog
        open={showApplyDefaultDay}
        onOpenChange={setShowApplyDefaultDay}
        defaultDay={defaultDay}
        instructorId={user?.id}
        slotInstances={slotInstances}
        bookings={bookings}
        initialDate={selectedDate}
      />

      <CreateBookableSlotModal
        open={showNewSlotModal}
        defaultSlotType="lesson"
        onOpenChange={setShowNewSlotModal}
        onSave={handleSaveCustomSlot}
        isSaving={createSlotsMutation.isPending}
        requireSubscription={!hasValidSub}
        slotDateTime={newSlotDateTime}
        slotInstances={slotInstances}
      />
    </div>
  );
}