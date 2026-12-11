import mongoose from 'mongoose';
import { get_config } from '../../shared/config/env.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';

const apply = process.argv.includes('--apply');
const migrate_codes = process.argv.includes('--codes');

await mongoose.connect(get_config().MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
try {
  if (!migrate_codes) {
    const city_updates = [];
    const zone_updates = [];
    const cities_by_id = new Map();
    let invalid_names = false;
    for (const city of await City.collection.find({}, { projection: { name_en: 1, storage_types: 1 } }).toArray()) {
      const storage_types = [];
      const names = new Map();
      const codes = new Map();
      let needs_update = false;
      for (const type of city.storage_types ?? []) {
        const name = String(type.name ?? '').trim();
        const name_key = name.normalize('NFKC').toLowerCase();
        if (!(type._id instanceof mongoose.Types.ObjectId && Object.keys(type).length === 3 && name === type.name && typeof type.is_active === 'boolean')) needs_update = true;
        if (!(name_key && !names.has(name_key))) {
          invalid_names = true;
          console.log('Review duplicate or missing storage type names:', city.name_en, String(city._id), name);
        }
        if (name.length > 100) {
          invalid_names = true;
          console.log('Review storage type name length:', city.name_en, String(city._id), name);
        }
        let _id = new mongoose.Types.ObjectId();
        if (mongoose.isValidObjectId(type._id)) _id = new mongoose.Types.ObjectId(type._id);
        names.set(name_key, _id);
        if (type.code) {
          const code = type.code.trim().toLowerCase();
          if (codes.has(code)) codes.set(code, null);
          else codes.set(code, _id);
        }
        storage_types.push({ _id, name, is_active: type.is_active !== false });
      }
      cities_by_id.set(String(city._id), { names, codes });
      if (needs_update) {
        city_updates.push({ id: city._id, storage_types });
      }
    }

    const warehouses = new Map();
    for (const warehouse of await Warehouse.collection.find({}, { projection: { city_id: 1 } }).toArray()) {
      warehouses.set(String(warehouse._id), cities_by_id.get(String(warehouse.city_id)));
    }
    const unresolved = [];
    for (const zone of await StorageZone.collection.find({ storage_type_id: null, storage_type: { $type: 'string' } },
      { projection: { warehouse_id: 1, storage_type: 1 } }).toArray()) {
      const city = warehouses.get(String(zone.warehouse_id));
      const key = zone.storage_type.normalize('NFKC').trim().toLowerCase();
      let type_id = city?.names.get(key);
      if (city?.codes.has(key)) type_id = city.codes.get(key);
      if (type_id) zone_updates.push({ id: zone._id, storage_type: zone.storage_type, type_id });
      else unresolved.push({ zone_id: String(zone._id), warehouse_id: String(zone.warehouse_id), storage_type: zone.storage_type });
    }
    console.log('City documents to update:', city_updates.length);
    console.log('Zone references to convert:', zone_updates.length);
    console.log('Unresolved zone references:', unresolved.length);
    if (unresolved.length) console.table(unresolved);

    if (apply) {
      if (invalid_names) throw new Error('Resolve the reported city storage type names before applying the migration.');
      if (city_updates.length + zone_updates.length) {
        const session = await mongoose.startSession();
        try {
          await session.withTransaction(async () => {
            for (const city of city_updates) {
              await City.collection.updateOne({ _id: city.id }, { $set: { storage_types: city.storage_types }, $inc: { procurement_revision: 1 } }, { session });
            }
            for (const zone of zone_updates) {
              await StorageZone.collection.updateOne({ _id: zone.id, storage_type: zone.storage_type, storage_type_id: null },
                { $set: { storage_type_id: zone.type_id }, $unset: { storage_type: 1 } }, { session });
            }
          });
        } finally {
          await session.endSession();
        }
      }
      await StorageZone.collection.createIndex({ storage_type_id: 1 });
      console.log('Storage type reference migration applied.');
    } else {
      console.log('Read-only report. Pause city, warehouse and zone writes before using --apply.');
    }
  } else {
    const counters = mongoose.connection.db.collection('counters');
    const plans = [];
    console.log('Warehouses without a city:', await Warehouse.collection.countDocuments({ city_id: null }));
    for (const [counter_id, model, prefix] of [['warehouse', Warehouse, 'WRH'], ['storage_zone', StorageZone, 'STR']]) {
      const records = await model.collection.find({}, { projection: { code: 1, name: 1, warehouse_id: 1 } }).sort({ _id: 1 }).toArray();
      const counter = await counters.findOne({ _id: counter_id });
      const pattern = new RegExp('^' + prefix + '-([1-9][0-9]*)$');
      const seen = new Set();
      const changes = [];
      let highest = 0;
      if (counter) highest = counter.sequence;
      for (const record of records) {
        const match = pattern.exec(record.code);
        if (match) {
          const number = Number(match[1]);
          if (!Number.isSafeInteger(number)) throw new Error('Unsafe sequence in ' + record.code);
          highest = Math.max(highest, number);
          if (!seen.has(number)) {
            seen.add(number);
            continue;
          }
        }
        changes.push(record);
      }
      if (!Number.isSafeInteger(highest + changes.length)) throw new Error('Sequence is out of range for ' + counter_id);
      let proposed = highest;
      const report = [];
      for (const record of changes) {
        proposed += 1;
        report.push({ id: record._id.toString(), name: record.name, old_code: record.code, proposed_code: prefix + '-' + proposed });
      }
      console.log(model.collection.name, { highest, changes: report.length });
      if (report.length) console.table(report);
      plans.push({ counter_id, model, prefix, highest, changes });
    }

    if (apply) {
      for (const plan of plans) {
        await counters.updateOne({ _id: plan.counter_id }, { $max: { sequence: plan.highest } }, { upsert: true });
        for (const record of plan.changes) {
          const counter = await counters.findOneAndUpdate({ _id: plan.counter_id }, { $inc: { sequence: 1 } }, { returnDocument: 'after' });
          const code = plan.prefix + '-' + counter.sequence;
          const updated = await plan.model.collection.updateOne({ _id: record._id, code: record.code }, { $set: { code } });
          if (updated.modifiedCount) console.log(record._id.toString(), record.code, '→', code);
        }
        await plan.model.createIndexes();
      }
    } else {
      console.log('Read-only report. Review the code changes with warehouse and zone writers paused before using --apply.');
    }
  }
} finally {
  await mongoose.disconnect();
}
