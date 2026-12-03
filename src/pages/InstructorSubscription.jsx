import React from 'react';
import { isNativePlatform } from '@/lib/platform';
import WebInstructorSubscription from '@/components/subscriptions/WebInstructorSubscription';
import NativeInstructorSubscription from '@/components/subscriptions/NativeInstructorSubscription';

export default function InstructorSubscription() {
  if (isNativePlatform()) {
    return <NativeInstructorSubscription />;
  }

  return <WebInstructorSubscription />;
}