import React from 'react';
import QuickLinkCards from '@/components/navigation/QuickLinkCards';
import { learnerOnlyLinks } from '@/components/navigation/roleBasedNav';

const myLearningLinks = learnerOnlyLinks.find(link => link.page === 'LearnerMyLearning')?.children || [];

export default function LearnerMyLearning() {
  return (
    <div className="min-h-screen bg-slate-50 p-5 sm:p-6">
      <div className="max-w-5xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#071739]">My Learning</h1>
          <p className="text-slate-600 mt-1 text-sm">Everything you need to learn, revise and track progress</p>
        </div>

        <QuickLinkCards items={myLearningLinks} />
      </div>
    </div>
  );
}