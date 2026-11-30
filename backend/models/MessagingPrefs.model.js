import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** A person's messaging preferences, and when they were last online. */
const prefsSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    sounds: { type: Boolean, default: true },
    inApp: { type: Boolean, default: true }, // pop-up notice for messages in other chats
    browser: { type: Boolean, default: false }, // desktop notifications (the browser also asks)
    previews: { type: Boolean, default: true }, // show message text in notifications
    showOnline: { type: Boolean, default: true }, // others see when I'm online / last seen
    lastSeenAt: { type: Date },
  },
  { timestamps: true }
);

prefsSchema.index({ tenantId: 1, userId: 1 }, { unique: true });

export default mongoose.model('MessagingPrefs', prefsSchema);
