import React from 'react';

export default function MobileTopBar() {
  return (
    <div
      aria-hidden="true"
      className="lg:hidden fixed inset-x-0 top-0 z-20 pointer-events-none bg-white/70 backdrop-blur-[2.5px]"
      style={{ height: 'calc(env(safe-area-inset-top) + 4.25rem)' }}
    />
  );
}