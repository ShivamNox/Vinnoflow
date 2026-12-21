// features/settings/Models/SettingsModel.js
import mongoose from 'mongoose';
import { createModelAdapter } from '../../../config/localStore.js';

const settingsSchema = new mongoose.Schema({
  setupComplete: { type: Boolean, default: false },
  serverUrl:     { type: String, default: '' },
  sessionSecret: { type: String, default: '' },
  admin: {
    email:        { type: String, default: '' },
    passwordHash: { type: String, default: '' },
    displayName:  { type: String, default: '' },
    avatarUrl:    { type: String, default: '' },
  },
  telegram: {
    apiId:       { type: String, default: '' },
    apiHash:     { type: String, default: '' },
    botToken:    { type: String, default: '' },
    dbChannelId: { type: String, default: '' },
    ownerId:     { type: String, default: '' },
    session:     { type: String, default: '' },
    userId:      { type: String, default: '' },
    phoneNumber: { type: String, default: '' },
    storageChannelId:        { type: String, default: '' },
    storageChannelAccessHash:{ type: String, default: '' },
    connected:   { type: Boolean, default: false },
  },
}, { timestamps: true });

const MongoSettings = mongoose.model('Settings', settingsSchema);
export const Settings = createModelAdapter(MongoSettings, 'Settings', {
  setupComplete: false,
  serverUrl: '',
  sessionSecret: '',
  admin: { email: '', passwordHash: '', displayName: '', avatarUrl: '' },
  telegram: {
    apiId: '',
    apiHash: '',
    botToken: '',
    dbChannelId: '',
    ownerId: '',
    session: '',
    userId: '',
    phoneNumber: '',
    storageChannelId: '',
    storageChannelAccessHash: '',
    connected: false,
  },
});
