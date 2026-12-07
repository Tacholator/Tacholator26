import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
import { ArrowLeft, CalendarDays, Loader2, Lock, Zap } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { useInstructorSubscription } from '@/hooks/useInstructorSubscription';
import { generateDefaultDaySlots } from '@/lib/defaultDay';
import DefaultDayPreview from '@/components/booking/DefaultDayPreview';

const DURATION_OPTIONS = [
  { value: 30, label: '30 minutes' },
  { value: 45, label: '45 minutes' },
  { value: 60, label: '1 hour' },
  { value: 90, label: '1.5 hours' },
  { value: 120, label: '2 hours' },
  { value: 180, label: '3 hours' },
  { value: 240, label: '4 hours' }
];

const GAP_OPTIONS = [
  { value: 0, label: 'No gap' },
  { value: 10, label: '10 minutes' },
  { value: 15, label: '15 minutes' },
  { value: 20, label: '20 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 45, label: '45 minutes' }
];

const BREAK_OPTIONS = [
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 45, label: '45 minutes' },
  { value: 60, label: '1 hour' },
  { value: 90, label: '1.5 hours' }
];

export default function CreateDefaultDay() {
  const [date, setDate] = useState(moment().format('YYYY-MM-DD'));
  const [startTime, setStartTime] = useState('09:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [lessonCount, setLessonCount] = useState(4);
  const [gapMinutes, setGapMinutes] = useState(15);
  const [lunchEnabled, setLunchEnabled] = useState(true);
  const [lunchStart, setLunchStart] = useState('12:00');
  const [lunchDuration, setLunchDuration] = useState(60);
  const [finishTime, setFinishTime] = useState('17:00');

  const navigate = useNavigate();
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

  const slots = useMemo(() => generateDefaultDaySlots({
    date,
    startTime,
    durationMinutes,
    lessonCount,
    lunchEnabled,
    lunchStart,
    lunchDurationMinutes: lunchDuration,
    gapMinutes,
    finishTime
  }), [date, startTime, durationMinutes, lessonCount, lunchEnabled, lunchStart, lunchDuration, gapMinutes, finishTime]);

  const lunchEnd = lunchEnabled
    ? moment(`2000-01-01 ${lunchStart}`, 'YYYY-MM-DD HH:mm').add(lunchDuration, 'minutes').format('HH:mm')
    : null;

  const publishMutation = useMutation({
    mutationFn: async () => {
      const clashingSlot = slotInstances.find(si => slots.some(s =>
        moment(s.startAtUtc).isBefore(moment(si.endAtUtc)) &&
        moment(s.endAtUtc).isAfter(moment(si.startAtUtc))
      ));
      if (clashingSlot) {
        throw new Error(`This day overlaps an existing slot at ${moment(clashingSlot.startAtUtc).local().format('D MMM HH:mm')}.`);
      }

      const clashingBooking = allBookings.find(b => {
        if (b.isDeleted) return false;
        if (!['confirmed', 'in_progress', 'completed'].includes(b.status)) return false;
        return slots.some(s =>
          moment(s.startAtUtc).isBefore(moment(b.endAtUtc)) &&
          moment(s.endAtUtc).isAfter(moment(b.startAtUtc))
        );
      });
      if (clashingBooking) {
        throw new Error(`This day overlaps a lesson at ${moment(clashingBooking.startAtUtc).local().format('D MMM HH:mm')}.`);
      }

      await base44.entities.BookableSlotInstance.bulkCreate(slots.map(s => ({
        instructorId: user.id,
        startAtUtc: s.startAtUtc,
        endAtUtc: s.endAtUtc,
        status: 'available'
      })));

      return slots.length;
    },
    onSuccess: (count) => {
      queryClient.invalidateQueries(['slotInstances']);
      toast({
        title: `${count} ${count === 1 ? 'slot' : 'slots'} published`,
        description: moment(date).format('ddd D MMM') + ' is ready to book.'
      });
      navigate('/Calendar');
    },
    onError: (error) => {
      toast({ title: 'Default day not created', description: error.message, variant: 'destructive' });
    }
  });

  const canPublish = slots.length > 0 && lessonCount > 0;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-teal-50/30 p-4 lg:p-8 pb-24 lg:pb-8">
      <div className="max-w-2xl mx-auto">
        <Link
          to="/CreateBookableSlots"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-[#071739] transition-colors mb-4"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Bookable Slots
        </Link>

        <div className="mb-6">
          <h1 className="text-2xl lg:text-3xl font-bold text-slate-800">Create a Default Day</h1>
          <p className="text-sm text-slate-500 mt-1">Set your day once and publish every lesson in it</p>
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

        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 space-y-5">
          <div className="space-y-2">
            <Label>Day</Label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Start time</Label>
              <TimePicker value={startTime} onChange={setStartTime} placeholder="Start" />
            </div>
            <div className="space-y-2">
              <Label>Finish time</Label>
              <TimePicker value={finishTime} onChange={setFinishTime} placeholder="Finish" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Lesson duration</Label>
              <Select value={String(durationMinutes)} onValueChange={(v) => setDurationMinutes(Number(v))}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Duration" />
                </SelectTrigger>
                <SelectContent>
                  {DURATION_OPTIONS.map(opt => (
                    <SelectItem key={opt.value} value={String(opt.value)}>{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Lessons per day</Label>
              <Input
                type="number"
                min={1}
                max={12}
                value={lessonCount}
                onChange={(e) => setLessonCount(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Gap between lessons</Label>
            <Select value={String(gapMinutes)} onValueChange={(v) => setGapMinutes(Number(v))}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Gap" />
              </SelectTrigger>
              <SelectContent>
                {GAP_OPTIONS.map(opt => (
                  <SelectItem key={opt.value} value={String(opt.value)}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-slate-500">Time kept free between pupils for planning and travel</p>
          </div>

          <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
            <Switch checked={lunchEnabled} onCheckedChange={setLunchEnabled} />
            <Label className="font-medium">Lunch break</Label>
          </div>

          {lunchEnabled && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Break starts</Label>
                <TimePicker value={lunchStart} onChange={setLunchStart} placeholder="Start" />
              </div>
              <div className="space-y-2">
                <Label>Break length</Label>
                <Select value={String(lunchDuration)} onValueChange={(v) => setLunchDuration(Number(v))}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Length" />
                  </SelectTrigger>
                  <SelectContent>
                    {BREAK_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={String(opt.value)}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div className="border-t border-slate-100 pt-4">
            <DefaultDayPreview
              slots={slots}
              requestedCount={lessonCount}
              lunchEnabled={lunchEnabled}
              lunchStart={lunchStart}
              lunchEnd={lunchEnd}
              gapMinutes={gapMinutes}
            />
          </div>

          <Button
            onClick={() => publishMutation.mutate()}
            disabled={!canPublish || publishMutation.isPending}
            className="w-full bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
          >
            {publishMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CalendarDays className="w-4 h-4" />
            )}
            Publish {slots.length > 0 ? `${slots.length} ${slots.length === 1 ? 'Slot' : 'Slots'}` : 'Day'}
          </Button>
        </div>
      </div>
    </div>
  );
}