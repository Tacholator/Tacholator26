import { createClientFromRequest } from 'npm:@base44/sdk@0.8.54';

// Keeps the pupil email stamped on lessons in step with the learner's login email,
// so a learner can always read their own lessons whichever screen created them.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const { pupilId, bookingId } = await req.json().catch(() => ({}));
    if (!pupilId && !bookingId) {
      return Response.json({ error: 'pupilId or bookingId is required' }, { status: 400 });
    }

    const entities = base44.asServiceRole.entities;

    let pupil = null;
    if (bookingId) {
      const booking = await entities.LessonBooking.get(bookingId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!booking) return Response.json({ error: 'Booking not found' }, { status: 404 });
      if (booking.pupilEmail) return Response.json({ skipped: true, reason: 'lesson already stamped' });
      if (!booking.pupilId) return Response.json({ skipped: true, reason: 'lesson has no pupil' });
      pupil = await entities.Pupil.get(booking.pupilId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!pupil) return Response.json({ skipped: true, reason: 'pupil record no longer exists' });
    } else {
      pupil = await entities.Pupil.get(pupilId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!pupil) return Response.json({ error: 'Pupil not found' }, { status: 404 });
    }

    // Learners sign in with their account email, so prefer it over the pupil record's own email
    let email = pupil.email;
    if (pupil.linkedUserId) {
      const linkedUser = await entities.User.get(pupil.linkedUserId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (linkedUser?.email) email = linkedUser.email;
    }
    if (!email) return Response.json({ skipped: true, reason: 'pupil has no email' });

    const stalePage = await entities.LessonBooking.filter(
      { pupilId: pupil.id, pupilEmail: { $ne: email } },
      { limit: 1 }
    );
    const stale = stalePage.items?.length || 0;

    if (stale > 0) {
      await entities.LessonBooking.updateMany({ pupilId: pupil.id }, { $set: { pupilEmail: email } });
    }

    return Response.json({ pupilId: pupil.id, pupilEmail: email, lessonsUpdated: stale > 0 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}