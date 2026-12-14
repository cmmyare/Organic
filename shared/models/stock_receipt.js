import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

export const receipt_statuses = ['Confirmed'];
const object_id = mongoose.Schema.Types.ObjectId;
const quantity = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const item_schema = new mongoose.Schema({
  purchase_order_item_id: { type: object_id, required: true },
  product_id: { type: object_id, ref: 'product', required: true },
  product_name: { type: String, required: true },
  sku: { type: String, required: true },
  purchase_unit_id: { type: object_id, ref: 'unit', required: true },
  purchase_unit_code: { type: String, required: true },
  purchase_conversion_factor: { ...quantity, min: 1 },
  selling_unit_id: { type: object_id, ref: 'unit', required: true },
  selling_unit_code: { type: String, required: true },
  selling_conversion_factor: { ...quantity, min: 1 },
  received_purchase_quantity_base: { ...quantity, min: 1 },
  expected_quantity_base: { ...quantity, required: false },
  actual_received_quantity_base: quantity,
  accepted_quantity_base: quantity,
  hold_quantity_base: quantity,
  rejected_quantity_base: quantity,
  accepted_storage_zone_id: { type: object_id, ref: 'storage_zone' },
  accepted_storage_zone_name: String,
  hold_storage_zone_id: { type: object_id, ref: 'storage_zone' },
  hold_storage_zone_name: String,
  harvest_date: Date,
  expiry_date: Date,
  expires_at: Date,
  quality_notes: { type: String, maxlength: 500 },
  quantity_variance_base: { type: Number, validate: Number.isSafeInteger },
  allocated_cost_cents: quantity,
  accepted_cost_cents: quantity,
  hold_cost_cents: quantity,
  rejected_cost_cents: quantity,
});

const stock_receipt_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true },
  idempotency_key: { type: String, required: true, select: false },
  request_hash: { type: String, required: true, select: false },
  purchase_order_id: { type: object_id, ref: 'purchase_order', required: true },
  purchase_id: { type: String, required: true },
  city_id: { type: object_id, ref: 'city', required: true },
  city_name: String,
  supplier_id: { type: object_id, ref: 'supplier', required: true },
  supplier_name: String,
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  warehouse_name: String,
  received_at: { type: Date, required: true },
  items: { type: [item_schema], validate: (items) => items.length > 0 },
  notes: { type: String, maxlength: 1000 },
  status: { type: Number, default: 0, min: 0, max: 0 },
  received_by: { type: object_id, ref: 'admin', required: true },
  received_by_name: String,
  confirmed_by: { type: object_id, ref: 'admin', required: true },
  confirmed_at: { type: Date, required: true },
}, { collection: 'stock_receipts', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

stock_receipt_schema.index({ purchase_order_id: 1, idempotency_key: 1 }, { unique: true });
stock_receipt_schema.index({ received_at: -1, _id: -1 });
stock_receipt_schema.index({ warehouse_id: 1, received_at: -1 });

stock_receipt_schema.plugin(regional_scope, { index: { received_at: -1, _id: -1 } });
export const StockReceipt = mongoose.model('stock_receipt', stock_receipt_schema);
