import mongoose from 'mongoose';
import { createModelAdapter } from '../../../config/localStore.js';

const scheduledEventSchema = new mongoose.Schema({
  eventId: { type: String, unique: true, required: true },
  title: { type: String, required: true, trim: true, maxlength: 120 },
  startsAt: { type: Date, required: true },
  alertEnabled: { type: Boolean, default: false },
  status: {
    type: String,
    enum: ['scheduled', 'calling', 'completed', 'missed', 'failed'],
    default: 'scheduled',
  },
  alertStatus: {
    type: String,
    enum: ['disabled', 'pending', 'calling', 'text_sent', 'text_only', 'delivered', 'missed', 'failed'],
    default: 'pending',
  },
  alertError: { type: String, default: '' },
}, { timestamps: true });
scheduledEventSchema.index({ status: 1, startsAt: 1 });

export const ScheduledEvent = createModelAdapter(
  mongoose.model('ScheduledEvent', scheduledEventSchema),
);
