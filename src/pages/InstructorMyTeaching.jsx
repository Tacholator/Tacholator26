import React from 'react';
import QuickLinkCards from '@/components/navigation/QuickLinkCards';
import { instructorOnlyLinks } from '@/components/navigation/roleBasedNav';

const myTeachingLinks = instructorOnlyLinks.find(link => link.page === 'InstructorMyTeaching')?.children || [];

export default function InstructorMyTeaching() {
  return (
    <div className="min-h-screen bg-slate-50 p-5 sm:p-6">
      <div className="max-w-5xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#071739]">My Teaching</h1>
          <p className="text-slate-600 mt-1 text-sm">Manage your teaching resources and tools</p>
        </div>

        <QuickLinkCards items={myTeachingLinks} />
      </div>
    </div>
  );
}