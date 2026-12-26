import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Category } from '../../shared/models/category.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Product } from '../../shared/models/product.js';
import { City } from '../../shared/models/city.js';
import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';
import { Supplier } from '../../shared/models/supplier.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { InventoryOperation } from '../../shared/models/inventory_operation.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { CustomerOrder } from '../../shared/models/customer_order.js';
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { DeliveryZone } from '../../shared/models/delivery_zone.js';
import { District } from '../../shared/models/district.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { name_collation } from '../../shared/constants/name_collation.js';

const categories = [
  { name_en: 'Fruits', name_so: 'Miro', sort_order: 1 },
  { name_en: 'Vegetables', name_so: 'Khudaar', sort_order: 2 },
];

const units = [
  { name_en: 'Piece', name_so: 'Xabbad', code: 'PCS', unit_type: 'COUNT', allow_decimal: false, base_unit: 'piece', conversion_factor: 1 },
  { name_en: 'Kilogram', name_so: 'Kiilo', code: 'KG', unit_type: 'WEIGHT', allow_decimal: true, base_unit: 'gram', conversion_factor: 1000 },
];

async function create_master_indexes() {
  await Promise.all([Category.createIndexes(), Unit.createIndexes(), Warehouse.createIndexes(), StorageZone.createIndexes(), Product.createIndexes(), ProductPrice.createIndexes(), City.createIndexes(), Supplier.createIndexes(), PurchaseOrder.createIndexes()]);
  await Promise.all([StockReceipt.createIndexes(), InventoryBatch.createIndexes(), StockMovement.createIndexes(), InventoryOperation.createIndexes()]);
  const old_batch_index = 'stock_receipt_id_1_stock_receipt_item_id_1_quality_status_1';
  if (await InventoryBatch.collection.indexExists(old_batch_index)) {
    await InventoryBatch.collection.dropIndex(old_batch_index);
  }
  await Promise.all([Country.createIndexes(), Region.createIndexes(), Customer.createIndexes(), CustomerAddress.createIndexes(), DeliveryZone.createIndexes(), CustomerOrder.createIndexes(), District.createIndexes(), DeliveryRoute.createIndexes()]);
}

export async function seed_master_data() {
  await create_master_indexes();
  const options = { upsert: true, includeResultMetadata: true };
  let created = 0;

  for (const category of categories) {
    const result = await Category.findOneAndUpdate(
      { name_en: category.name_en },
      { $setOnInsert: { ...category, is_active: true } },
      { ...options, collation: name_collation },
    );
    if (!result.lastErrorObject.updatedExisting) created += 1;
  }
  for (const unit of units) {
    const result = await Unit.findOneAndUpdate({ code: unit.code }, { $setOnInsert: { ...unit, is_active: true } }, options);
    if (!result.lastErrorObject.updatedExisting) created += 1;
  }
  const now = new Date();
  const city = await City.findOneAndUpdate({ $or: [{ unique_id: 'CITY-MGQ' }, { code: 'MGQ' }, { name_en: 'Mogadishu' }] }, { $setOnInsert: {
    unique_id: 'CITY-MGQ', code: 'MGQ', name_en: 'Mogadishu', name_so: 'Muqdisho', created_at: now, updated_at: now,
    currency: 'USD', timezone: 'Africa/Mogadishu', is_active: true,
  } }, { ...options, timestamps: false, collation: name_collation });
  if (!city.lastErrorObject.updatedExisting) created += 1;
  return { created, total: categories.length + units.length + 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { get_config } = await import('../../shared/config/env.js');
  await mongoose.connect(get_config().MONGO_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
  try {
    if (process.argv.includes('--indexes-only')) {
      await create_master_indexes();
      console.log('Master data indexes ready.');
    } else {
      const { created, total } = await seed_master_data();
      console.log(`Master data: ${created} created, ${total - created} already present.`);
    }
  } finally {
    await mongoose.disconnect();
  }
}
