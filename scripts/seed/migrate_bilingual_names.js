import mongoose from 'mongoose';
import { City } from '../../shared/models/city.js';
import { Category } from '../../shared/models/category.js';
import { get_config } from '../../shared/config/env.js';

const models = [City, Category];
const legacy_fields = ['name_en', 'name_so'].map((field) => field + '_normalized');
const filter = { $or: legacy_fields.map((field) => ({ [field]: { $exists: true } })) };
const unset = Object.fromEntries(legacy_fields.map((field) => [field, '']));
const apply = process.argv.includes('--apply');

await mongoose.connect(get_config().MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
try {
  const report = [];
  for (const { collection } of models) {
    const indexes = await collection.indexes().catch((error) => {
      if (error.code === 26) return [];
      throw error;
    });
    const retired = indexes.filter(({ key }) =>
      Object.keys(key).length === 1 && legacy_fields.some((field) => key[field] === 1),
    ).map(({ name }) => name);
    const records = await collection.countDocuments(filter);
    report.push({ collection, retired });
    console.log(collection.name, { records, retired_indexes: retired });
  }

  if (apply) {
    for (const model of models) await model.createIndexes();
    for (const { collection, retired } of report) {
      for (const name of retired) await collection.dropIndex(name);
      const result = await collection.updateMany(filter, { $unset: unset });
      console.log(collection.name, { updated_records: result.modifiedCount });
    }
  } else {
    console.log('Read-only report. Use --apply to migrate.');
  }
} finally {
  await mongoose.disconnect();
}
