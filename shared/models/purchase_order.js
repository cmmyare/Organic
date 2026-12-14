import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';
import { charge_operations, charge_methods, purchase_statuses } from '../constants/procurement.js';

const object_id = mongoose.Schema.Types.ObjectId;
const cents = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const item_schema = new mongoose.Schema({
  product_id: { type: object_id, ref: 'product', required: true },
  product_name: { type: String, required: true },
  sku: { type: String, required: true },
  selling_unit_id: { type: object_id, ref: 'unit' },
  selling_unit_code: String,
  selling_unit_type: String,
  selling_conversion_factor: { type: Number, min: 1, validate: Number.isSafeInteger },
  purchase_unit_id: { type: object_id, ref: 'unit', required: true },
  purchase_unit_code: { type: String, required: true },
  purchase_unit_type: { type: String, required: true },
  purchase_conversion_factor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  ordered_quantity: { type: String, required: true },
  ordered_quantity_base: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  expected_qty_per_purchase_unit_base: { type: Number, min: 1, validate: Number.isSafeInteger },
  expected_inventory_qty_base: { type: Number, min: 1, validate: Number.isSafeInteger },
  unit_cost_cents: cents,
  line_total_cents: cents,
  received_purchase_quantity_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  actual_received_quantity_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  accepted_quantity_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  hold_quantity_base: { type: Number, min: 0, validate: Number.isSafeInteger },
  rejected_quantity_base: { type: Number, min: 0, validate: Number.isSafeInteger },
});

const applied_charge_schema = new mongoose.Schema({
  charge_id: { type: object_id, required: true },
  charge_code: { type: String, required: true },
  charge_name: { type: String, required: true },
  operation: { type: Number, required: true, min: 0, max: charge_operations.length - 1, validate: Number.isInteger },
  calculation_type: { type: Number, required: true, min: 0, max: charge_methods.length - 1, validate: Number.isInteger },
  configured_amount_cents: cents,
  configured_percentage_bps: { type: Number, min: 0, validate: Number.isSafeInteger },
  applied_amount_cents: cents,
  percentage_bps: { type: Number, min: 0, validate: Number.isSafeInteger },
  calculation_base_cents: { ...cents, required: false },
  entered_value: { ...cents, required: false },
}, { _id: false });

const purchase_order_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true },
  purchase_order_number: { type: String, required: true, unique: true },
  city_id: { type: object_id, ref: 'city', required: true },
  supplier_id: { type: object_id, ref: 'supplier', required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  city_name: String,
  warehouse_name: String,
  supplier_snapshot: { name: String, contact_name: String, phone: String, email: String, location: String },
  purchase_date: { type: Date, required: true },
  expected_delivery_date: Date,
  items: [item_schema],
  charges: [applied_charge_schema],
  procurement_revision: { type: Number, required: true },
  revision: { type: Number, default: 0 },
  receipt_count: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
  subtotal_cents: cents,
  total_additions_cents: cents,
  total_deductions_cents: cents,
  total_amount_cents: cents,
  currency: { type: String, required: true },
  status: { type: Number, required: true, min: 0, max: purchase_statuses.length - 1, validate: Number.isInteger },
  notes: String,
  cancellation_reason: String,
  confirmed_at: Date,
  confirmed_by: { type: object_id, ref: 'admin' },
  cancelled_at: Date,
  cancelled_by: { type: object_id, ref: 'admin' },
  created_by: { type: object_id, ref: 'admin', required: true },
  updated_by: { type: object_id, ref: 'admin', required: true },
}, { collection: 'purchase_orders', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

purchase_order_schema.index({ purchase_date: -1, _id: -1 });
purchase_order_schema.index({ city_id: 1, purchase_date: -1 });
purchase_order_schema.index({ supplier_id: 1, purchase_date: -1 });

purchase_order_schema.plugin(regional_scope, { index: { purchase_date: -1, _id: -1 } });
export const PurchaseOrder = mongoose.model('purchase_order', purchase_order_schema);

