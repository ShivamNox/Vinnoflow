// config/db.js
import mongoose from 'mongoose';

let _connected = false;
let _connectedUri = '';

export async function connectDB(uri) {
  if (!uri) return { ok: false, error: 'No URI provided' };
  const wasSelected = _connected;
  try {
    if (_connected) {
      if (mongoose.connection.readyState === 1 && uri === _connectedUri) return { ok: true };
      _connected = false;
      await mongoose.disconnect();
    }
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
    _connected = true;
    _connectedUri = uri;
    console.log('[db] MongoDB connected:', mongoose.connection.host);
    return { ok: true };
  } catch (err) {
    _connected = wasSelected;
    _connectedUri = '';
    console.error('[db] MongoDB connect failed:', err.message);
    return { ok: false, error: err.message };
  }
}

export function isConnected() {
  return mongoose.connection.readyState === 1;
}

export function isMongoSelected() {
  return _connected || Boolean(process.env.MONGO_URI);
}

export async function disconnectDB() {
  _connected = false;
  _connectedUri = '';
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}

export default connectDB;
