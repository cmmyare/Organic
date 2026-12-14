import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const object_id = mongoose.Schema.Types.ObjectId;
const quantity = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const stock_movement_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true },
  city_id: { type: object_id, ref: 'city', required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  storage_zone_id: { type: object_id, ref: 'storage_zone', required: true },
  product_id: { type: object_id, ref: 'product', required: true },
  batch_id: { type: object_id, ref: 'inventory_batch', required: true },
  movement_type: { type: Number, default: 0, min: 0, max: 0 },
  reference_type: { type: String, default: 'stock_receipt', required: true },
  reference_id: { type: object_id, required: true },
  quantity_base: { ...quantity, min: 1 },
  quantity_before_base: quantity,
  quantity_after_base: quantity,
  performed_by: { type: object_id, ref: 'admin', required: true },
  notes: String,
}, { collection: 'stock_movements', timestamps: { createdAt: 'created_at', updatedAt: false } });

stock_movement_schema.index({ batch_id: 1, movement_type: 1, reference_type: 1, reference_id: 1 }, { unique: true });

stock_movement_schema.plugin(regional_scope, { index: { warehouse_id: 1, created_at: -1 } });
export const StockMovement = mongoose.model('stock_movement', stock_movement_schema);
