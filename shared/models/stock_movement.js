import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

export const movement_types = ['Receive', 'Adjust In', 'Adjust Out', 'Wastage', 'Transfer In', 'Transfer Out', 'Quality Release In', 'Quality Release Out', 'Reserve', 'Release Reservation'];

const object_id = mongoose.Schema.Types.ObjectId;
const quantity = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const stock_movement_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true },
  city_id: { type: object_id, ref: 'city', required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  storage_zone_id: { type: object_id, ref: 'storage_zone', required: true },
  product_id: { type: object_id, ref: 'product', required: true },
  batch_id: { type: object_id, ref: 'inventory_batch', required: true },
  movement_type: { type: Number, default: 0, min: 0, max: movement_types.length - 1, validate: Number.isInteger },
  reference_type: { type: String, default: 'stock_receipt', required: true },
  reference_id: { type: object_id, required: true },
  quantity_base: { ...quantity, min: 1 },
  quantity_before_base: quantity,
  quantity_after_base: quantity,
  reserved_before_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  reserved_after_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  cost_change_cents: { type: Number, validate: Number.isSafeInteger },
  currency: String,
  performed_by: { type: object_id, ref: 'admin', required: true },
  notes: String,
}, { collection: 'stock_movements', timestamps: { createdAt: 'created_at', updatedAt: false } });

stock_movement_schema.index({ batch_id: 1, movement_type: 1, reference_type: 1, reference_id: 1 }, { unique: true });
stock_movement_schema.index({ created_at: -1, _id: -1 });

stock_movement_schema.plugin(regional_scope, { index: { warehouse_id: 1, created_at: -1 } });
stock_movement_schema.index({ region_id: 1, created_at: -1, _id: -1 });
export const StockMovement = mongoose.model('stock_movement', stock_movement_schema);
