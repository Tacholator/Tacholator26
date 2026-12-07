import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import moment from 'moment';
import { ArrowLeft, CalendarDays, Lock, Zap } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { useInstructorSubscription } from '@/hooks/useInstructorSubscription';
import InstructorMonthCalendar from '@/components/booking/InstructorMonthCalendar';
import DaySlotsDialog from '@/components/booking/DaySlotsDialog';
import CreateBookableSlotModal from '@/components/booking/CreateBookableSlotModal';
import ApplyDefaultDayDialog from '@/components/booking/ApplyDefaultDayDialog';

export default function CreateBookableSlots() {
  const [selectedDate, setSelectedDate] = useState(null);
  const [showDayDialog, setShowDayDialog] = useState(false);
  const [showNewSlotModal, setShowNewSlotModal] = useState(false);
  const [newSlotDateTime, setNewSlotDateTime] = useState(null);
  const [showApplyDefaultDay, setShowApplyDefaultDay] = useState(false);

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

  const { data: pupils = [] } = useQuery({
    queryKey: ['pupils', user?.id],
    queryFn: () => base44.entities.Pupil.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const { data: calendarRules = [] } = useQuery({
    queryKey: ['calendarRules', user?.id],
    queryFn: () => base44.entities.CalendarRule.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const { data: defaultDays = [] } = useQuery({
    queryKey: ['defaultDay', user?.id],
    queryFn: () => base44.entities.DefaultDay.filter({ instructorId: user.id }),
    enabled: !!user?.id
  });

  const defaultDay = defaultDays[0];

  const slotsForSelectedDate = useMemo(() => {
    if (!selectedDate) return [];
    return slotInstances
      .filter(slot => moment(slot.startAtUtc).local().format('YYYY-MM-DD') === selectedDate)
      .sort((a, b) => moment(a.startAtUtc).valueOf() - moment(b.startAtUtc).valueOf());
  }, [slotInstances, selectedDate]);

  const bookingsForSelectedDate = useMemo(() => {
    if (!selectedDate) return [];
    return bookings.filter(b =>
      moment(b.startAtUtc).local().format('YYYY-MM-DD') === selectedDate
      && ['confirmed', 'pending', 'reserved_pending', 'in_progress'].includes(b.status)
    );
  }, [bookings, selectedDate]);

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

  const deleteSlotsMutation = useMutation({
    mutationFn: async (slotsToDelete) => {
      await Promise.all(slotsToDelete.map(slot => base44.entities.BookableSlotInstance.delete(slot.id)));
      return slotsToDelete.length;
    },
    onSuccess: (count) => {
      queryClient.invalidateQueries(['slotInstances']);
      toast({ title: count === 1 ? 'Slot deleted' : `${count} slots deleted` });
    },
    onError: (error) => {
      toast({ title: 'Could not delete slots', description: error.message, variant: 'destructive' });
    }
  });

  const openDay = (dateMoment) => {
    setSelectedDate(dateMoment.format('YYYY-MM-DD'));
    setShowDayDialog(true);
  };

  const handleCalendarItemClick = (item) => {
    openDay(moment(item.startAtUtc).local());
  };

  const handleCalendarCreateSlot = (isoDateTime) => {
    setNewSlotDateTime(moment(isoDateTime).format('YYYY-MM-DD HH:mm'));
    setShowNewSlotModal(true);
  };

  const handleCreateCustom = () => {
    setNewSlotDateTime(`${selectedDate} 09:00`);
    setShowDayDialog(false);
    setShowNewSlotModal(true);
  };

  const handleApplyDefaultDay = () => {
    setShowDayDialog(false);
    setShowApplyDefaultDay(true);
  };

  const handleSaveCustomSlot = (data) => {
    const duration = moment(data.endTime, 'HH:mm').diff(moment(data.startTime, 'HH:mm'), 'minutes');
    createSlotsMutation.mutate({
      startDate: data.startDate,
      startTime: data.startTime,
      duration: duration > 0 ? duration : 60,
      repeatWeekly: data.repeatWeekly,
      selectedDays: data.selectedDays,
      stopDate: data.stopDate
    }, {
      onSuccess: () => setShowNewSlotModal(false)
    });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-teal-50/30 p-4 lg:p-8 pb-24 lg:pb-8">
      <div className="max-w-5xl mx-auto">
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
            {defaultDay ? 'Update default day' : 'Create a default day'}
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

        <InstructorMonthCalendar
          slotInstances={slotInstances}
          bookings={bookings}
          pupils={pupils}
          rules={calendarRules}
          onDayClick={openDay}
          onSlotClick={handleCalendarItemClick}
          onBookingClick={handleCalendarItemClick}
          onCreateSlot={handleCalendarCreateSlot}
        />

      </div>

      <DaySlotsDialog
        open={showDayDialog}
        onOpenChange={setShowDayDialog}
        date={selectedDate}
        slots={slotsForSelectedDate}
        bookings={bookingsForSelectedDate}
        onAddSlot={handleCreateCustom}
        onApplyDefaultDay={handleApplyDefaultDay}
        onDeleteSlots={(slotsToDelete) => deleteSlotsMutation.mutate(slotsToDelete)}
        isDeleting={deleteSlotsMutation.isPending}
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
        lessonOnly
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