import mongoose from 'mongoose';

export const NOTIFICATION_TYPES = [
  'client_owner', // you became a client's owner
  'client_mention', // someone mentioned you on a client's timeline
  'client_task', // a client task was assigned to you
  'client_task_due', // a client task is due today
  'client_invoice_overdue', // an invoice you own went overdue
  'team_invitation', 'team_membership', 'team_assignment', 'team_announcement', 'team_mention', 'team_reminder', 'team_meeting',
  'event_reminder', // an event you're going to starts soon
  'event_changed', // its time or place changed
  'event_cancelled',
  'event_postponed',
  'event_deleted',
  'waitlist_promoted', // you got a place
  'map_boundary', // someone sharing their location entered or left an area you watch
  'document_shared', // someone shared a document or folder with you
  'message_group_added', // someone added you to a group chat
  'message_report', // (administrators) someone reported a message
  'report_scheduled', // a scheduled report snapshot is ready, or a schedule needs its owner's attention
  'report_alert', // a report alert's condition is true
];

const { ObjectId } = mongoose.Schema.Types;

const notificationSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, maxlength: 500 },
    link: { type: String, maxlength: 500 }, // in-app path, e.g. /calendar?event=…&occurrence=…
    eventId: { type: ObjectId, ref: 'CalendarEvent' },
    occurrenceKey: { type: String },
    readAt: { type: Date, default: null },
    // Makes a notification send once: a reminder per person per occurrence.
    dedupeKey: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

notificationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
notificationSchema.index({ tenantId: 1, userId: 1, readAt: 1 });
notificationSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
// Old notifications clear themselves after 90 days.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export default mongoose.model('Notification', notificationSchema);
