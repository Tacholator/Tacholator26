import React from 'react';
import { Link } from 'react-router-dom';
import { createPageUrl } from '@/utils';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';

export default function MobileAccountButton({ user }) {
  const initial =
    user?.firstName?.[0] ||
    user?.full_name?.[0] ||
    user?.email?.[0]?.toUpperCase() ||
    'U';

  return (
    <Link
      to={createPageUrl('Account')}
      aria-label="Account"
      className="lg:hidden fixed right-4 z-30 rounded-full ring-2 ring-white shadow-lg active:scale-95 transition-transform"
      style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
    >
      <Avatar className="h-11 w-11">
        <AvatarFallback className="bg-gradient-to-br from-[#F7B602] to-[#d99f02] text-[#071739] font-bold text-base">
          {initial}
        </AvatarFallback>
      </Avatar>
    </Link>
  );
}