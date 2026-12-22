import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { isConnected, isMongoSelected } from './db.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const STORE_FILE = path.join(DATA_DIR, 'local-db.json');
const models = new Map();
let writeQueue = Promise.resolve();

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

async function readStore() {
  try {
    return JSON.parse(await fs.readFile(STORE_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function updateStore(mutator) {
  const operation = writeQueue.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await fs.mkdir(DATA_DIR, { recursive: true });
    const temporaryFile = `${STORE_FILE}.tmp`;
    await fs.writeFile(temporaryFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    await fs.rename(temporaryFile, STORE_FILE);
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

function getPath(object, key) {
  return key.split('.').reduce((value, part) => value == null ? undefined : value[part], object);
}

function setPath(object, key, value) {
  const parts = key.split('.');
  let target = object;
  for (const part of parts.slice(0, -1)) {
    if (!target[part] || typeof target[part] !== 'object') target[part] = {};
    target = target[part];
  }
  target[parts[parts.length - 1]] = value;
}

function matches(document, query = {}) {
  return Object.entries(query).every(([key, expected]) => {
    const actual = getPath(document, key);
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
      return Object.entries(expected).every(([operator, value]) => {
        if (operator === '$options') return true;
        if (operator === '$exists') return (actual !== undefined) === value;
        if (operator === '$ne') return actual !== value;
        if (operator === '$in') return value.includes(actual);
        if (operator === '$regex') return new RegExp(value, expected.$options || '').test(String(actual ?? ''));
        if (operator === '$gt') return actual > value;
        if (operator === '$gte') return actual >= value;
        if (operator === '$lt') return actual < value;
        if (operator === '$lte') return actual <= value;
        return false;
      });
    }
    return actual === expected;
  });
}

function applyUpdate(document, update) {
  const values = update.$set || update;
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith('$')) continue;
    setPath(document, key, value);
  }
}

function projected(document, projection) {
  if (!projection) return clone(document);
  const fields = Array.isArray(projection) ? projection : String(projection).split(/\s+/);
  const result = {};
  for (const field of fields.filter(Boolean)) {
    if (field.startsWith('-')) continue;
    const value = getPath(document, field);
    if (value !== undefined) setPath(result, field, value);
  }
  if (document._id !== undefined) result._id = document._id;
  return result;
}

class LocalDocument {
  constructor(model, values = {}) {
    Object.assign(this, clone(values));
    Object.defineProperty(this, '_localModel', { value: model, enumerable: false });
  }

  async save() {
    const values = clone(Object.fromEntries(Object.entries(this)));
    if (['Settings', 'HDHub4u', 'ScraperSettings'].includes(this._localModel.collectionName)) {
      const now = new Date().toISOString();
      values.createdAt = values.createdAt || now;
      values.updatedAt = now;
      this.createdAt = values.createdAt;
      this.updatedAt = now;
    }
    const collection = this._localModel.collectionName;
    await updateStore(store => {
      const rows = store[collection] || (store[collection] = []);
      const index = rows.findIndex(row => row._id === values._id);
      if (index < 0) rows.push(values);
      else rows[index] = values;
    });
    return this;
  }
}

class LocalQuery {
  constructor(model, kind, query, projection) {
    this.model = model;
    this.kind = kind;
    this.query = query;
    this.projection = projection;
    this.sortSpec = null;
    this.offset = 0;
    this.max = Infinity;
    this.asLean = false;
  }

  lean() { this.asLean = true; return this; }
  sort(spec) { this.sortSpec = spec; return this; }
  skip(amount) { this.offset = Math.max(0, Number(amount) || 0); return this; }
  limit(amount) { this.max = Math.max(0, Number(amount) || 0); return this; }

  async exec() {
    const store = await readStore();
    const rows = (store[this.model.collectionName] || []).filter(row => matches(row, this.query));
    if (this.kind === 'count') return rows.length;
    if (this.sortSpec) {
      rows.sort((a, b) => {
        for (const [key, direction] of Object.entries(this.sortSpec)) {
          const left = getPath(a, key);
          const right = getPath(b, key);
          if (left === right) continue;
          if (left == null) return -1 * direction;
          if (right == null) return 1 * direction;
          return (left < right ? -1 : 1) * direction;
        }
        return 0;
      });
    }
    const selected = this.kind === 'one' ? rows.slice(0, 1) : rows.slice(this.offset, this.offset + this.max);
    const documents = selected.map(row => {
      const value = projected(row, this.projection);
      return this.asLean ? value : new LocalDocument(this.model, value);
    });
    return this.kind === 'one' ? documents[0] || null : documents;
  }

  then(resolve, reject) { return this.exec().then(resolve, reject); }
  catch(reject) { return this.exec().catch(reject); }
  finally(callback) { return this.exec().finally(callback); }
}

function makeLocalModel(modelName, collectionName, defaults = {}) {
  const model = { modelName, collectionName };
  class LocalModel extends LocalDocument {
    constructor(values = {}) {
      super(model, { ...clone(defaults), ...values, _id: values._id || new mongoose.Types.ObjectId().toString() });
    }
  }

  Object.assign(LocalModel, {
    find: (query = {}, projection) => new LocalQuery(model, 'many', query, projection),
    findOne: (query = {}, projection) => new LocalQuery(model, 'one', query, projection),
    findById: id => new LocalQuery(model, 'one', { _id: id }),
    countDocuments: query => new LocalQuery(model, 'count', query),
    create: async values => {
      const document = new LocalModel(values);
      await document.save();
      return document;
    },
    updateOne: async (query, update) => updateStore(store => {
      const rows = store[collectionName] || (store[collectionName] = []);
      const row = rows.find(item => matches(item, query));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    }),
    deleteOne: async query => updateStore(store => {
      const rows = store[collectionName] || (store[collectionName] = []);
      const index = rows.findIndex(item => matches(item, query));
      if (index < 0) return { deletedCount: 0 };
      rows.splice(index, 1);
      return { deletedCount: 1 };
    }),
    deleteMany: async query => updateStore(store => {
      const rows = store[collectionName] || (store[collectionName] = []);
      const remaining = rows.filter(item => !matches(item, query));
      const deletedCount = rows.length - remaining.length;
      store[collectionName] = remaining;
      return { deletedCount };
    }),
    findOneAndUpdate: async (query, update, options = {}) => updateStore(store => {
      const rows = store[collectionName] || (store[collectionName] = []);
      let row = rows.find(item => matches(item, query));
      if (!row && options.upsert) {
        row = { ...query, _id: new mongoose.Types.ObjectId().toString() };
        applyUpdate(row, update);
        rows.push(row);
      } else if (row) {
        applyUpdate(row, update);
      }
      return row ? new LocalModel(row) : null;
    }),
    findOneAndDelete: async query => updateStore(store => {
      const rows = store[collectionName] || (store[collectionName] = []);
      const index = rows.findIndex(item => matches(item, query));
      if (index < 0) return null;
      return new LocalModel(rows.splice(index, 1)[0]);
    }),
    findByIdAndDelete: id => LocalModel.findOneAndDelete({ _id: id }),
    aggregate: async pipeline => {
      let rows = clone((await readStore())[collectionName] || []);
      for (const stage of pipeline) {
        if (stage.$match) rows = rows.filter(row => matches(row, stage.$match));
        if (stage.$group) {
          const groups = new Map();
          for (const row of rows) {
            const key = getPath(row, stage.$group._id.replace(/^\$/, ''));
            if (!groups.has(key)) groups.set(key, { _id: key, folderCount: 0 });
            const group = groups.get(key);
            for (const [field, expr] of Object.entries(stage.$group)) {
              if (field !== '_id' && expr.$sum !== undefined) group[field] += expr.$sum;
            }
          }
          rows = [...groups.values()];
        }
        if (stage.$sort) {
          rows.sort((a, b) => {
            for (const [key, direction] of Object.entries(stage.$sort)) {
              const left = getPath(a, key), right = getPath(b, key);
              if (left !== right) return (left < right ? -1 : 1) * direction;
            }
            return 0;
          });
        }
      }
      return rows;
    },
  });
  return LocalModel;
}

export function createModelAdapter(mongooseModel, collectionName = mongooseModel.modelName, defaults = {}) {
  const localModel = makeLocalModel(mongooseModel.modelName, collectionName, defaults);
  models.set(collectionName, { mongooseModel, localModel });
  return new Proxy(localModel, {
    get(target, property) {
      if (!isMongoSelected()) return Reflect.get(target, property);
      const value = mongooseModel[property];
      if (typeof value !== 'function') return value;
      return (...args) => {
        if (!isConnected()) throw new Error('MongoDB is selected but not connected');
        return value.apply(mongooseModel, args);
      };
    },
    construct(_target, args) {
      if (!isMongoSelected()) return new localModel(...args);
      if (!isConnected()) throw new Error('MongoDB is selected but not connected');
      return new mongooseModel(...args);
    },
  });
}

export async function migrateLocalData(uri = '') {
  await Promise.all([
    import('../features/settings/Models/SettingsModel.js'),
    import('../features/tgcloud/Models/FileModels.js'),
    import('../features/tgcloud/Models/BotModels.js'),
    import('../features/scrapers/Models/HDHub4uModel.js'),
    import('../features/scrapers/Models/ScraperSettingsModel.js'),
    import('../features/scheduler/Models/ScheduledEventModel.js'),
  ]);
  const store = await readStore();
  const migrationKey = crypto.createHash('sha256').update(uri).digest('hex');
  if (store._meta?.migratedTo === migrationKey) return;
  const identities = {
    Folder: ['folderId'],
    FolderFile: ['uniqueId'],
    ShareLink: ['token'],
    ScraperSettings: ['name'],
    HDHub4u: ['link'],
    ActiveChannel: ['channelId'],
  };
  const conflicts = [];
  for (const [collectionName, { mongooseModel }] of models) {
    const rows = store[collectionName] || [];
    if (collectionName === 'Settings') continue;
    for (const row of rows) {
      for (const identityField of identities[collectionName] || ['_id']) {
        const identity = row[identityField];
        if (identity === undefined || identity === null) continue;
        const existing = await mongooseModel.findOne({ [identityField]: identity }).lean();
        if (existing) conflicts.push(`${collectionName}.${identityField}=${identity}`);
      }
      if (collectionName === 'Folder') {
        const duplicateName = await mongooseModel.findOne({
          name: row.name,
          parentId: row.parentId ?? null,
        }).lean();
        if (duplicateName) conflicts.push(`Folder.name=${row.name},parentId=${row.parentId ?? 'null'}`);
      }
    }
  }
  if (conflicts.length) {
    throw new Error(`Local data conflicts with MongoDB records: ${conflicts.slice(0, 5).join(', ')}`);
  }
  for (const [collectionName, { mongooseModel }] of models) {
    for (const row of store[collectionName] || []) {
      if (collectionName === 'Settings') {
        let existing = await mongooseModel.findOne({});
        if (!existing) {
          await mongooseModel.create(row);
          continue;
        }
        for (const [key, value] of Object.entries(row)) {
          if (key === '_id' || value == null) continue;
          if (typeof value === 'object' && !Array.isArray(value)) {
            const merged = { ...(existing[key]?.toObject?.() || existing[key] || {}) };
            for (const [nestedKey, nestedValue] of Object.entries(value)) {
              if (nestedValue !== '' && nestedValue != null && nestedValue !== false) merged[nestedKey] = nestedValue;
            }
            existing[key] = merged;
          } else if (value !== '') {
            existing[key] = value;
          }
        }
        await existing.save();
      } else {
        await mongooseModel.create(row);
      }
    }
  }
  await updateStore(data => {
    data._meta = { ...(data._meta || {}), migratedTo: migrationKey };
  });
}
