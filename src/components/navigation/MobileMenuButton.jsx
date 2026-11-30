import React from 'react';
import { Menu } from 'lucide-react';

export default function MobileMenuButton({ onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Menu"
      className="lg:hidden fixed left-4 z-30 flex items-center justify-center w-11 h-11 rounded-full bg-[#F7B602] shadow-lg text-[#071739] active:scale-95 transition-transform"
      style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
    >
      <Menu className="w-5 h-5 stroke-2" />
    </button>
  );
}