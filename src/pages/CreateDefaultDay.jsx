import React, { useEffect, useMemo, useState } from 'react';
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
import { ArrowLeft, Loader2, Lock, Save, Zap } from 'lucide-react';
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
  const [startTime, setStartTime] = useState('09:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [lessonCountInput, setLessonCountInput] = useState('4');
  const lessonCount = Number(lessonCountInput) || 0;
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

  const { data: savedDays = [] } = useQuery({
    queryKey: ['defaultDay', user?.id],
    queryFn: () => base44.entities.DefaultDay.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const savedDay = savedDays[0];

  useEffect(() => {
    if (!savedDay) return;
    if (savedDay.startTime) setStartTime(savedDay.startTime);
    if (savedDay.finishTime) setFinishTime(savedDay.finishTime);
    if (savedDay.durationMinutes) setDurationMinutes(savedDay.durationMinutes);
    if (savedDay.lessonCount) setLessonCountInput(String(savedDay.lessonCount));
    if (savedDay.gapMinutes !== undefined && savedDay.gapMinutes !== null) setGapMinutes(savedDay.gapMinutes);
    setLunchEnabled(!!savedDay.lunchEnabled);
    if (savedDay.lunchStart) setLunchStart(savedDay.lunchStart);
    if (savedDay.lunchDurationMinutes) setLunchDuration(savedDay.lunchDurationMinutes);
  }, [savedDay?.id]);

  const slots = useMemo(() => generateDefaultDaySlots({
    date: moment().format('YYYY-MM-DD'),
    startTime,
    durationMinutes,
    lessonCount,
    lunchEnabled,
    lunchStart,
    lunchDurationMinutes: lunchDuration,
    gapMinutes,
    finishTime
  }), [startTime, durationMinutes, lessonCount, lunchEnabled, lunchStart, lunchDuration, gapMinutes, finishTime]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        instructorId: user.id,
        startTime,
        finishTime,
        durationMinutes,
        lessonCount,
        gapMinutes,
        lunchEnabled,
        lunchStart,
        lunchDurationMinutes: lunchDuration
      };
      if (savedDay) return base44.entities.DefaultDay.update(savedDay.id, payload);
      return base44.entities.DefaultDay.create(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries(['defaultDay']);
      toast({
        title: 'Default day saved',
        description: 'You can apply it to any date from your calendar.'
      });
      navigate('/Calendar');
    },
    onError: (error) => {
      toast({ title: 'Default day not saved', description: error.message, variant: 'destructive' });
    }
  });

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
          <h1 className="text-2xl lg:text-3xl font-bold text-slate-800">
            {savedDay ? 'Update your Default Day' : 'Create a Default Day'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">Save your standard day once, then apply it to any date from your calendar</p>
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
                inputMode="numeric"
                min={1}
                max={12}
                value={lessonCountInput}
                onChange={(e) => setLessonCountInput(e.target.value.replace(/[^0-9]/g, ''))}
              />
              {lessonCount < 1 && (
                <p className="text-xs text-rose-600">Enter at least one lesson.</p>
              )}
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
              lunchEnd={lunchEnabled
                ? moment(`2000-01-01 ${lunchStart}`, 'YYYY-MM-DD HH:mm').add(lunchDuration, 'minutes').format('HH:mm')
                : null}
              gapMinutes={gapMinutes}
            />
          </div>

          <Button
            onClick={() => saveMutation.mutate()}
            disabled={lessonCount < 1 || slots.length === 0 || saveMutation.isPending || !user?.id}
            className="w-full bg-[#071739] hover:bg-[#0e2a5a] text-white gap-2"
          >
            {saveMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            {savedDay ? 'Save' : 'Create Default'}
          </Button>
        </div>
      </div>
    </div>
  );
}