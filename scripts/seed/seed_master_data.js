import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Category } from '../../shared/models/category.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';

const categories = [
  { name_en: 'Fruits', name_so: 'Miro', sort_order: 1 },
  { name_en: 'Vegetables', name_so: 'Khudaar', sort_order: 2 },
];

const units = [
  { name_en: 'Piece', name_so: 'Xabbad', code: 'PCS', unit_type: 'COUNT', allow_decimal: false, base_unit: 'piece', conversion_factor: 1 },
  { name_en: 'Kilogram', name_so: 'Kiilo', code: 'KG', unit_type: 'WEIGHT', allow_decimal: true, base_unit: 'gram', conversion_factor: 1000 },
];

export async function seed_master_data() {
  await Promise.all([Category.createIndexes(), Unit.createIndexes(), Warehouse.createIndexes(), StorageZone.createIndexes(), Product.createIndexes(), ProductPrice.createIndexes()]);
  const options = { upsert: true, includeResultMetadata: true };
  let created = 0;

  for (const category of categories) {
    const name_en_normalized = category.name_en.toLowerCase();
    const result = await Category.findOneAndUpdate(
      { name_en_normalized },
      { $setOnInsert: { ...category, name_en_normalized, name_so_normalized: category.name_so.toLowerCase(), is_active: true } },
      options,
    );
    if (!result.lastErrorObject.updatedExisting) created += 1;
  }
  for (const unit of units) {
    const result = await Unit.findOneAndUpdate({ code: unit.code }, { $setOnInsert: { ...unit, is_active: true } }, options);
    if (!result.lastErrorObject.updatedExisting) created += 1;
  }
  return { created, total: categories.length + units.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { get_config } = await import('../../shared/config/env.js');
  await mongoose.connect(get_config().MONGO_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
  try {
    const { created, total } = await seed_master_data();
    console.log(`Master data: ${created} created, ${total - created} already present.`);
  } finally {
    await mongoose.disconnect();
  }
}
