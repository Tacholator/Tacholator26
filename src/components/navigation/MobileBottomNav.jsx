import React from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import useKeyboardOpen from '@/hooks/useKeyboardOpen';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import {
  Home,
  Users,
  CalendarPlus,
  BookMarked,
  CalendarDays,
  Calendar,
  GraduationCap,
  BookOpen
} from 'lucide-react';

const instructorNavItems = [
  {
    id: 'home',
    label: 'Home',
    icon: Home,
    page: 'Home'
  },
  {
    id: 'schedule',
    label: 'Schedule',
    icon: CalendarDays,
    page: 'InstructorSchedule'
  },
  {
    id: 'calendar',
    label: 'Calendar',
    icon: Calendar,
    page: 'Calendar'
  },
  {
    id: 'pupils',
    label: 'Pupils',
    icon: Users,
    page: 'PupilList'
  },
  {
    id: 'teaching',
    label: 'My Teaching',
    icon: GraduationCap,
    page: 'InstructorMyTeaching'
  }
];

const pupilNavItems = [
  {
    id: 'home',
    label: 'Home',
    icon: Home,
    page: 'Home'
  },
  {
    id: 'book',
    label: 'Book Lesson',
    icon: CalendarPlus,
    page: 'LearnerBookingCalendar'
  },
  {
    id: 'mybookings',
    label: 'My Bookings',
    icon: BookMarked,
    page: 'LearnerMyBookings'
  },
  {
    id: 'learning',
    label: 'My Learning',
    icon: BookOpen,
    page: 'LearnerMyLearning'
  }
];

export default function MobileBottomNav({ userId, currentPageName, isInstructor }) {
  // Fetch pupil status for learners
  const { data: pupilProfile } = useQuery({
    queryKey: ['learnerPupilProfile', userId],
    queryFn: async () => {
      if (isInstructor || !userId) return null;
      const pupils = await base44.entities.Pupil.filter({ linkedUserId: userId });
      return pupils.length > 0 ? pupils[0] : null;
    },
    enabled: !!userId && !isInstructor
  });
  
  const keyboardOpen = useKeyboardOpen();

  const pupilStatus = pupilProfile?.status || 'Active';
  
  // For OnHold/Stopped pupils, only show booking. Passed pupils get full nav.
  const navItems = isInstructor 
    ? instructorNavItems 
    : (pupilStatus !== 'Active' && pupilStatus !== 'Passed'
        ? pupilNavItems.filter(item => item.id === 'book')
        : pupilNavItems);



  // Rendered straight into <body> so no page wrapper (transforms, overflow or
  // scrolling containers) can drag the bar with the content while scrolling
  return createPortal(
    <div
      className="lg:hidden fixed inset-x-0 bottom-0 z-50"
      style={{
        // Safe-area inset is applied once, in --bottom-nav-offset (see index.css),
        // with a minimal 6px visual gap and a sane ceiling.
        paddingBottom: 'var(--bottom-nav-offset)',
        paddingLeft: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
        paddingRight: 'calc(0.75rem + env(safe-area-inset-right, 0px))',
        // Hidden while typing so it never covers form fields above the keyboard
        visibility: keyboardOpen ? 'hidden' : 'visible',
        pointerEvents: keyboardOpen ? 'none' : 'auto'
      }}
    >
      <div className="flex items-center justify-around h-16 bg-white rounded-[1.75rem] shadow-xl border border-slate-200/80 px-2">
        {navItems.map((item) => {
          const Icon = item.icon;

          const isActive = currentPageName === item.page || (item.id === 'home' && currentPageName === 'Home');

          return (
            <Link
              key={item.id}
              to={createPageUrl(item.page)}
              className={`flex flex-col items-center justify-center flex-1 h-full relative transition-colors ${
                isActive 
                  ? 'text-[#071739]' 
                  : 'text-slate-500 active:text-[#071739]'
              }`}
            >
              <div className={`relative flex items-center justify-center w-9 h-9 rounded-full transition-colors ${isActive ? 'bg-blue-100' : ''}`}>
                <Icon className={`w-5 h-5 ${isActive ? 'stroke-[2.5]' : 'stroke-2'}`} />
              </div>
              <span className={`text-[11px] mt-1 leading-tight text-center ${isActive ? 'font-semibold' : 'font-medium'}`}>
                {item.label}
              </span>
            </Link>
          );
        })}

      </div>
    </div>,
    document.body
  );
}