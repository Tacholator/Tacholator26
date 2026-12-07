import moment from 'moment';

/**
 * Builds the times for a default teaching day.
 * Walks forward from the start time in lesson-sized blocks, steps over the
 * lunch break, and stops when the requested number of lessons is reached or
 * the next lesson would run past the finish time.
 */
export const generateDefaultDaySlots = ({
  date,
  startTime,
  durationMinutes,
  lessonCount,
  lunchEnabled,
  lunchStart,
  lunchDurationMinutes,
  gapMinutes,
  finishTime
}) => {
  const slots = [];
  if (!date || !startTime || !durationMinutes || !lessonCount) return slots;

  const base = '2000-01-01';
  const at = (time) => moment(`${base} ${time}`, 'YYYY-MM-DD HH:mm');

  const finish = finishTime ? at(finishTime) : null;
  const lunchStarts = lunchEnabled && lunchStart ? at(lunchStart) : null;
  const lunchEnds = lunchStarts
    ? lunchStarts.clone().add(lunchDurationMinutes || 0, 'minutes')
    : null;

  let cursor = at(startTime);
  let guard = 0;

  while (slots.length < lessonCount && guard < 60) {
    guard += 1;
    const end = cursor.clone().add(durationMinutes, 'minutes');

    if (finish && end.isAfter(finish)) break;

    if (lunchStarts && cursor.isBefore(lunchEnds) && end.isAfter(lunchStarts)) {
      cursor = lunchEnds.clone();
      continue;
    }

    const startAt = moment(`${date} ${cursor.format('HH:mm')}`, 'YYYY-MM-DD HH:mm');
    const endAt = moment(`${date} ${end.format('HH:mm')}`, 'YYYY-MM-DD HH:mm');

    slots.push({
      start: cursor.format('HH:mm'),
      end: end.format('HH:mm'),
      startAtUtc: startAt.utc().format(),
      endAtUtc: endAt.utc().format()
    });

    cursor = end.clone().add(gapMinutes || 0, 'minutes');
  }

  return slots;
};