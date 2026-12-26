import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

export const customer_order_statuses = ['Draft', 'Confirmed', 'Cancelled'];

const object_id = mongoose.Schema.Types.ObjectId;
const integer = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const optional_cents = { type: Number, default: null, min: 0, validate: (value) => value === null || Number.isSafeInteger(value) };

const allocation_schema = new mongoose.Schema({
  batch_id: { type: object_id, ref: 'inventory_batch', required: true },
  batch_code: { type: String, required: true },
  warehouse_id: { type: object_id, ref: 'warehouse', required: true },
  storage_zone_id: { type: object_id, ref: 'storage_zone', required: true },
  quantity_base: { ...integer, min: 1 },
  expiry_date: Date,
}, { _id: false });

const item_schema = new mongoose.Schema({
  product_id: { type: object_id, ref: 'product', required: true },
  product_name: { type: String, required: true },
  sku: { type: String, required: true },
  selling_unit_id: { type: object_id, ref: 'unit', required: true },
  selling_unit_code: { type: String, required: true },
  selling_conversion_factor: { ...integer, min: 1 },
  quantity_base: { ...integer, min: 1 },
  price_type: { type: String, enum: ['RETAIL'], default: 'RETAIL' },
  product_price_id: { type: object_id, ref: 'product_price', default: null },
  unit_price_cents: optional_cents,
  line_total_cents: optional_cents,
  allocations: { type: [allocation_schema], default: [] },
});

const customer_snapshot_schema = new mongoose.Schema({
  unique_id: { type: String, required: true },
  name: { type: String, required: true },
  business_name: { type: String, default: null },
  phone: { type: String, required: true },
  normalized_phone: { type: String, required: true },
  customer_type_id: { type: object_id, required: true },
  customer_type_name: { type: String, default: null },
  account_classification: { type: String, enum: ['PERSONAL', 'BUSINESS'], required: true },
}, { _id: false });

const location_schema = new mongoose.Schema({
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true },
}, { _id: false });

const address_snapshot_schema = new mongoose.Schema({
  unique_id: { type: String, required: true },
  address_name: { type: String, required: true },
  address: { type: String, required: true },
  landmark: { type: String, default: '' },
  district_id: { type: object_id, ref: 'district', default: null },
  district_name: { type: String, default: null },
  location: { type: location_schema, default: null },
  contact_name: { type: String, default: '' },
  contact_phone: { type: String, default: null },
  delivery_instructions: { type: String, default: '' },
}, { _id: false });

const route_snapshot_schema = new mongoose.Schema({
  source_district_id: { type: object_id, ref: 'district', required: true },
  source_district_name: { type: String, required: true },
  destination_district_id: { type: object_id, ref: 'district', required: true },
  destination_district_name: { type: String, required: true },
  delivery_fee_cents: integer,
}, { _id: false });

// Orders created before delivery routes keep their zone snapshot.
const zone_snapshot_schema = new mongoose.Schema({
  unique_id: { type: String, required: true },
  name: { type: String, required: true },
  delivery_fee_cents: integer,
  minimum_order_amount_cents: integer,
  is_free_delivery_enabled: { type: Boolean, required: true },
  free_delivery_minimum_cents: optional_cents,
}, { _id: false });

const customer_order_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true, match: /^ORD-[1-9]\d*$/ },
  source: { type: String, enum: ['ADMIN'], required: true, immutable: true },
  order_type: { type: String, enum: ['ONE_TIME'], required: true, immutable: true },
  status: { type: Number, default: 0, min: 0, max: customer_order_statuses.length - 1, validate: Number.isInteger },
  revision: { ...integer, default: 0 },
  city_id: { type: object_id, ref: 'city', required: true },
  city_name: { type: String, required: true },
  customer_id: { type: object_id, ref: 'customer', required: true },
  customer_snapshot: { type: customer_snapshot_schema, required: true },
  customer_address_id: { type: object_id, ref: 'customer_address', default: null },
  address_snapshot: { type: address_snapshot_schema, default: null },
  delivery_route_id: { type: object_id, ref: 'delivery_route', default: null },
  route_snapshot: { type: route_snapshot_schema, default: null },
  delivery_zone_id: { type: object_id, ref: 'delivery_zone', default: null },
  zone_snapshot: { type: zone_snapshot_schema, default: null },
  warehouse_id: { type: object_id, ref: 'warehouse', default: null },
  warehouse_name: { type: String, default: null },
  items: { type: [item_schema], default: [] },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  subtotal_cents: optional_cents,
  delivery_fee_cents: optional_cents,
  is_free_delivery: { type: Boolean, default: false },
  total_amount_cents: optional_cents,
  notes: { type: String, default: '', maxlength: 1000 },
  cancellation_reason: { type: String, maxlength: 500 },
  confirmed_at: Date,
  confirmed_by: { type: object_id, ref: 'admin' },
  cancelled_at: Date,
  cancelled_by: { type: object_id, ref: 'admin' },
  created_by: { type: object_id, ref: 'admin', required: true },
  updated_by: { type: object_id, ref: 'admin', required: true },
  draft_key: { type: String, required: true, select: false },
  draft_hash: { type: String, required: true, select: false },
  confirm_key: { type: String, select: false },
  confirm_hash: { type: String, select: false },
  cancel_key: { type: String, select: false },
  cancel_hash: { type: String, select: false },
}, { collection: 'customer_orders', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

customer_order_schema.index({ created_by: 1, draft_key: 1 }, { unique: true });
customer_order_schema.index({ created_at: -1, _id: -1 });
customer_order_schema.index({ city_id: 1, status: 1, created_at: -1 });
customer_order_schema.index({ warehouse_id: 1, status: 1, created_at: -1 });
customer_order_schema.index({ customer_id: 1, created_at: -1 });
customer_order_schema.index({ 'customer_snapshot.normalized_phone': 1 });

customer_order_schema.plugin(regional_scope, { index: { created_at: -1, _id: -1 } });
customer_order_schema.index({ region_id: 1, status: 1, created_at: -1 });
export const CustomerOrder = mongoose.model('customer_order', customer_order_schema);
