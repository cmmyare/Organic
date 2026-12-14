import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';
import { supplier_types } from '../constants/procurement.js';

const supplier_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true },
  name: { type: String, required: true, maxlength: 100 },
  supplier_type: { type: Number, required: true, min: 0, max: supplier_types.length - 1, validate: Number.isInteger },
  contact_name: { type: String, required: true, maxlength: 100 },
  phone: { type: String, required: true, match: /^\+?\d{7,15}$/ },
  email: { type: String, maxlength: 254 },
  location: { type: String, required: true, maxlength: 150 },
  address: { type: String, maxlength: 300 },
  city_ids: [{ type: mongoose.Schema.Types.ObjectId, ref: 'city' }],
  notes: { type: String, maxlength: 1000 },
  is_active: { type: Boolean, default: true },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'suppliers', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

supplier_schema.index({ city_ids: 1, is_active: 1, name: 1 });

supplier_schema.plugin(regional_scope, { mode: 'supplier' });
export const Supplier = mongoose.model('supplier', supplier_schema);

