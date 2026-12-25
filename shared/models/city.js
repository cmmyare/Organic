import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';
import { charge_operations, charge_methods } from '../constants/procurement.js';
import { name_collation } from '../constants/name_collation.js';

const charge_schema = new mongoose.Schema({
  name: { type: String, required: true, maxlength: 100 },
  code: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,29}$/ },
  operation: { type: Number, required: true, min: 0, max: charge_operations.length - 1, validate: Number.isInteger },
  calculation_type: { type: Number, required: true, min: 0, max: charge_methods.length - 1, validate: Number.isInteger },
  default_amount_cents: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
  default_percentage_bps: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
  allow_override: { type: Boolean, default: false },
  is_required: { type: Boolean, default: false },
  is_active: { type: Boolean, default: true },
  sort_order: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
});

const storage_type_schema = new mongoose.Schema({
  name: { type: String, required: true, maxlength: 100, trim: true },
  is_active: { type: Boolean, default: true },
});

const customer_type_schema = new mongoose.Schema({
  name: { type: String, required: true, maxlength: 100, trim: true },
  account_classification: { type: String, enum: ['PERSONAL', 'BUSINESS'], required: true },
  is_active: { type: Boolean, default: true },
});

const center_location_schema = new mongoose.Schema({
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true },
}, { _id: false });

const city_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true },
  name_en: { type: String, required: true, maxlength: 100 },
  name_so: { type: String, required: true, maxlength: 100 },
  code: { type: String, required: true, unique: true, match: /^[A-Z][A-Z0-9_-]{1,19}$/ },
  currency: { type: String, default: 'USD', required: true },
  timezone: { type: String, required: true },
  is_active: { type: Boolean, default: true },
  storage_types: { type: [storage_type_schema], default: [] },
  customer_types: { type: [customer_type_schema], default: [] },
  center_location: { type: center_location_schema, default: null },
  adjustment_reasons: { type: [storage_type_schema], default: [] },
  wastage_reasons: { type: [storage_type_schema], default: [] },
  expiry_warning_days: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
  require_adjustment_notes: { type: Boolean, default: false },
  require_wastage_notes: { type: Boolean, default: false },
  procurement_revision: { type: Number, default: 0 },
  purchase_write_version: { type: Number, default: 0, select: false },
  procurement_settings: {
    type: [charge_schema],
    validate: (charges) => new Set(charges.map((charge) => charge.code)).size === charges.length,
  },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'cities', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

city_schema.index({ name_en: 1 }, { unique: true, collation: name_collation });
city_schema.index({ name_so: 1 }, { unique: true, collation: name_collation });

city_schema.plugin(regional_scope, { index: { name_en: 1 } });
export const City = mongoose.model('city', city_schema);

