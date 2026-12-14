import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const object_id = mongoose.Schema.Types.ObjectId;
const integer = { type: Number, validate: Number.isSafeInteger };
const quantity = { ...integer, min: 0, required: true };
const inventory_operation_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true },
  operation_type: { ...quantity, max: 3 },
  batch_id: { type: object_id, ref: 'inventory_batch', required: true },
  batch_code: { type: String, required: true },
  destination_batch_id: { type: object_id, ref: 'inventory_batch' },
  destination_batch_code: String,
  city_id: { type: object_id, ref: 'city', required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  storage_zone_id: { type: object_id, ref: 'storage_zone', required: true },
  destination_zone_id: { type: object_id, ref: 'storage_zone' },
  product_id: { type: object_id, ref: 'product', required: true },
  product_name: { type: String, required: true },
  sku: { type: String, required: true },
  selling_unit_code: { type: String, required: true },
  selling_conversion_factor: { ...quantity, min: 1 },
  currency: { type: String, required: true },
  quantity_before_base: quantity,
  quantity_change_base: { ...integer, required: true },
  quantity_after_base: quantity,
  reserved_quantity_base: quantity,
  approved_quantity_base: { ...integer, min: 0 },
  rejected_quantity_base: { ...integer, min: 0 },
  uninspected_quantity_base: { ...integer, min: 0 },
  cost_before_cents: quantity,
  cost_change_cents: { ...integer, required: true },
  cost_after_cents: quantity,
  valuation_basis: String,
  reason_id: object_id,
  reason_name: String,
  disposal_at: Date,
  notes: String,
  performed_by: { type: object_id, ref: 'admin', required: true },
  performed_by_name: { type: String, required: true },
  idempotency_key: { type: String, required: true, select: false },
  request_hash: { type: String, required: true, select: false },
}, { collection: 'inventory_operations', timestamps: { createdAt: 'created_at', updatedAt: false } });

inventory_operation_schema.index({ batch_id: 1, idempotency_key: 1 }, { unique: true });
inventory_operation_schema.index({ city_id: 1, reason_id: 1 });
inventory_operation_schema.index({ operation_type: 1, created_at: -1, _id: -1 });
inventory_operation_schema.plugin(regional_scope, { index: { operation_type: 1, created_at: -1, _id: -1 } });
export const InventoryOperation = mongoose.model('inventory_operation', inventory_operation_schema);
