import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const location_schema = new mongoose.Schema({
  type: { type: String, enum: ['Point'], required: true },
  coordinates: { type: [Number], required: true },
}, { _id: false });

const customer_address_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true, match: /^ADR-[1-9]\d*$/ },
  customer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'customer', required: true, immutable: true },
  city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true },
  district_id: { type: mongoose.Schema.Types.ObjectId, ref: 'district', default: null },
  delivery_zone_id: { type: mongoose.Schema.Types.ObjectId, ref: 'delivery_zone', default: null },
  address_name: { type: String, required: true, maxlength: 60 },
  address: { type: String, required: true, maxlength: 300 },
  landmark: { type: String, default: '', maxlength: 150 },
  location: { type: location_schema, default: null },
  contact_name: { type: String, default: '', maxlength: 100 },
  contact_phone: { type: String, default: null, maxlength: 20 },
  delivery_instructions: { type: String, default: '', maxlength: 500 },
  is_default: { type: Boolean, default: false },
  is_active: { type: Boolean, default: true },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'customer_addresses', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

customer_address_schema.index({ customer_id: 1, created_at: 1 });
customer_address_schema.index({ customer_id: 1, is_default: 1 }, { unique: true, partialFilterExpression: { is_default: true } });
customer_address_schema.index({ district_id: 1 });
customer_address_schema.index({ delivery_zone_id: 1 });
customer_address_schema.index({ location: '2dsphere' });

customer_address_schema.plugin(regional_scope, { index: { city_id: 1 } });
export const CustomerAddress = mongoose.model('customer_address', customer_address_schema);
