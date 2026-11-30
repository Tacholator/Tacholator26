import React from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { Bell } from 'lucide-react';

export default function MobileNotificationButton({ count = 0, isInstructor }) {
  return (
    <Link
      to={createPageUrl(isInstructor ? 'InstructorNotifications' : 'LearnerNotifications')}
      aria-label="Notifications"
      className="lg:hidden fixed right-[4.25rem] z-30 flex items-center justify-center w-11 h-11 rounded-full bg-[#071739] text-white shadow-lg active:scale-95 transition-transform"
      style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
    >
      <Bell className="w-5 h-5 stroke-2" />
      {count > 0 && (
        <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center border-2 border-white">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}