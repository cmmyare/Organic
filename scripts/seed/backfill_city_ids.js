import mongoose from 'mongoose';
import { City } from '../../shared/models/city.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { name_collation } from '../../shared/constants/name_collation.js';
import { get_config } from '../../shared/config/env.js';
import { seed_master_data } from './seed_master_data.js';

const apply = process.argv.includes('--apply');
const assign_prices = process.argv.includes('--assign-legacy-prices-to-mogadishu');
const old_indexes = ['product_id_1_price_type_1_effective_from_1', 'product_id_1_price_type_1'];

await mongoose.connect(get_config().MONGO_URI, { serverSelectionTimeoutMS: 10000, autoIndex: false });
try {
  const [warehouses, prices, indexes] = await Promise.all([
    Warehouse.find({ city_id: null }).select('code name city').lean(),
    ProductPrice.find({ city_id: null }).select('product_id price_type amount_cents effective_from effective_to').lean(),
    ProductPrice.listIndexes().catch((error) => {
      if (error.code === 26) return [];
      throw error;
    }),
  ]);
  const matched = warehouses.filter((row) => ['mogadishu', 'muqdisho', 'mgq'].includes(String(row.city || '').normalize('NFKC').trim().toLowerCase()));
  const retired = indexes.filter((index) => old_indexes.includes(index.name)).map((index) => index.name);
  console.log('Warehouses eligible for Mogadishu assignment:');
  console.table(matched);
  console.log('Warehouses requiring manual city selection:');
  console.table(warehouses.filter((row) => !matched.includes(row)));
  console.log('Prices missing city assignment:');
  console.table(prices);
  console.log('Legacy indexes to replace:', retired);
  if (apply) {
    await seed_master_data();
    const city = await City.findOne({ code: 'MGQ', name_en: 'Mogadishu', name_so: 'Muqdisho' }).collation(name_collation).select('_id').lean();
    if (!city) throw new Error('The Mogadishu seed does not match the expected city names and code.');
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        if (assign_prices && prices.length) {
          const rows = await ProductPrice.find({ city_id: { $in: [null, city._id] } }).select('product_id price_type effective_from effective_to')
            .sort({ effective_from: 1 }).session(session).lean();
          const end_times = new Map();
          for (const row of rows) {
            const key = `${row.product_id}/${row.price_type}`;
            if (end_times.get(key) > row.effective_from.getTime()) throw new Error(`Overlapping legacy and Mogadishu price intervals for ${key}.`);
            end_times.set(key, row.effective_to?.getTime() ?? Infinity);
          }
          await ProductPrice.updateMany({ city_id: null, _id: { $in: prices.map((row) => row._id) } },
            { $set: { city_id: city._id } }, { session, timestamps: false });
        }
        for (const row of matched) {
          await Warehouse.collection.updateOne({ _id: row._id, city_id: null, city: row.city },
            { $set: { city_id: city._id } }, { session });
        }
      });
    } finally {
      await session.endSession();
    }
    for (const name of retired) await ProductPrice.collection.dropIndex(name);
    console.log(assign_prices ? 'Backfill applied.' : 'Warehouse assignments and index updates applied. Legacy prices remain unassigned.');
  } else {
    console.log('Dry run. The database was not changed.');
  }
} finally {
  await mongoose.disconnect();
}

