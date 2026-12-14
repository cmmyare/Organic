import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

export const batch_quality_statuses = ['Accepted', 'On Hold'];
export const batch_statuses = ['Active', 'Depleted', 'Closed'];
const object_id = mongoose.Schema.Types.ObjectId;
const quantity = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const inventory_batch_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true },
  product_id: { type: object_id, ref: 'product', required: true },
  product_name: { type: String, required: true },
  sku: { type: String, required: true },
  purchase_order_id: { type: object_id, ref: 'purchase_order', required: true },
  purchase_order_item_id: { type: object_id, required: true },
  stock_receipt_id: { type: object_id, ref: 'stock_receipt', required: true },
  stock_receipt_item_id: { type: object_id, required: true },
  supplier_id: { type: object_id, ref: 'supplier', required: true },
  city_id: { type: object_id, ref: 'city', required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  storage_zone_id: { type: object_id, ref: 'storage_zone', required: true },
  selling_unit_id: { type: object_id, ref: 'unit', required: true },
  selling_unit_code: { type: String, required: true },
  selling_conversion_factor: { ...quantity, min: 1 },
  initial_quantity_base: { ...quantity, min: 1 },
  quantity_on_hand_base: quantity,
  reserved_quantity_base: { ...quantity, default: 0 },
  total_cost_cents: quantity,
  remaining_cost_cents: quantity,
  currency: String,
  source_batch_id: { type: object_id, ref: 'inventory_batch' },
  source_operation_id: { type: object_id, ref: 'inventory_operation' },
  revision: { ...quantity, default: 0 },
  rejected_quantity_base: { ...quantity, default: 0 },
  received_at: { type: Date, required: true },
  harvest_date: Date,
  expiry_date: Date,
  expires_at: Date,
  quality_status: { type: Number, required: true, min: 0, max: 1, validate: Number.isInteger },
  status: { type: Number, required: true, default: 0, min: 0, max: 2, validate: Number.isInteger },
  created_by: { type: object_id, ref: 'admin', required: true },
}, { collection: 'inventory_batches', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

inventory_batch_schema.index({ stock_receipt_id: 1, stock_receipt_item_id: 1, quality_status: 1, source_operation_id: 1 }, { unique: true });
inventory_batch_schema.index({ city_id: 1, warehouse_id: 1, product_id: 1, status: 1, quality_status: 1, expires_at: 1 });
inventory_batch_schema.index({ storage_zone_id: 1, received_at: -1 });
inventory_batch_schema.index({ product_id: 1 });
inventory_batch_schema.index({ received_at: -1, _id: -1 });

inventory_batch_schema.plugin(regional_scope, { index: { warehouse_id: 1, product_id: 1 } });
export const InventoryBatch = mongoose.model('inventory_batch', inventory_batch_schema);
