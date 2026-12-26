import mongoose from 'mongoose';
import { name_collation } from '../constants/name_collation.js';
import { regional_scope } from '../utils/regional_scope.js';

const district_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true, match: /^DST-[1-9]\d*$/ },
  city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true, immutable: true },
  name: { type: String, required: true, maxlength: 100 },
  is_active: { type: Boolean, default: true },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'districts', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

district_schema.index({ city_id: 1, name: 1 }, { unique: true, collation: name_collation });

district_schema.plugin(regional_scope, { index: { name: 1 } });
export const District = mongoose.model('district', district_schema);
