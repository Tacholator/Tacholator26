import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';

// Keeps every progress view in sync for both the instructor and the pupil.
// Query keys are invalidated per pupil so any open progress screen refreshes
// as soon as a skill, topic time or mock test result is saved.
const PROGRESS_SOURCES = [
  { entity: 'DrivingSkillProgress', keys: ['drivingProgress'] },
  { entity: 'MockTestResult', keys: ['mockTestResults', 'mockTests'] },
  { entity: 'TopicHoursLog', keys: ['topicHoursLog'] },
  { entity: 'LessonTopicDuration', keys: ['lessonTopicDurations'] },
];

export function useProgressRealtime(pupilId) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!pupilId) return undefined;

    const unsubscribers = PROGRESS_SOURCES.map(({ entity, keys }) =>
      base44.entities[entity].subscribe((event) => {
        const changedPupilId = event?.data?.pupilId;
        if (changedPupilId && changedPupilId !== pupilId) return;
        keys.forEach((key) => queryClient.invalidateQueries([key, pupilId]));
      })
    );

    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [pupilId, queryClient]);
}

export default useProgressRealtime;