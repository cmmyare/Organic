import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const business_details_schema = new mongoose.Schema({
  business_name: { type: String, required: true, maxlength: 150 },
  contact_person: { type: String, maxlength: 100 },
  contact_phone: { type: String, maxlength: 20 },
  registration_number: { type: String, maxlength: 60 },
  business_address: { type: String, maxlength: 300 },
}, { _id: false });

const customer_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true, match: /^CUS-[1-9]\d*$/ },
  city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true },
  customer_type_id: { type: mongoose.Schema.Types.ObjectId, required: true },
  account_classification: { type: String, enum: ['PERSONAL', 'BUSINESS'], required: true },
  first_name: { type: String, required: true, maxlength: 60 },
  last_name: { type: String, required: true, maxlength: 60 },
  phone: { type: String, required: true, maxlength: 30 },
  phone_country_code: { type: String, required: true, match: /^\+[1-9]\d{0,2}$/ },
  normalized_phone: { type: String, required: true, match: /^\+[1-9]\d{6,14}$/ },
  email: { type: String, default: null, maxlength: 254 },
  preferred_language: { type: String, enum: ['so', 'en'], required: true },
  business_details: { type: business_details_schema, default: null },
  registration_source: { type: String, enum: ['ADMIN', 'APP'], required: true, immutable: true },
  is_phone_verified: { type: Boolean, default: false },
  is_active: { type: Boolean, default: true },
  notes: { type: String, default: '', maxlength: 1000 },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'customers', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

customer_schema.index({ normalized_phone: 1 }, { unique: true });
customer_schema.index({ city_id: 1, created_at: -1 });
customer_schema.index({ customer_type_id: 1 });

customer_schema.plugin(regional_scope, { index: { created_at: -1 } });
export const Customer = mongoose.model('customer', customer_schema);
