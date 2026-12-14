import mongoose from 'mongoose';
import { name_collation } from '../constants/name_collation.js';
import { regional_scope } from '../utils/regional_scope.js';

const country_schema = new mongoose.Schema({
 unique_id: { type: String, required: true, unique: true, immutable: true },
 name_en: { type: String, required: true, maxlength: 100 },
 name_so: { type: String, required: true, maxlength: 100 },
 country_code: { type: String, required: true, unique: true, match: /^[A-Z]{2}$/ },
 phone_code: { type: String, required: true, match: /^\+[1-9]\d{0,2}$/ },
 currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
 timezone: { type: String, required: true },
 is_active: { type: Boolean, default: true },
 created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
 updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'countries', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

country_schema.index({ name_en: 1 }, { unique: true, collation: name_collation });
country_schema.index({ name_so: 1 }, { unique: true, collation: name_collation });
country_schema.plugin(regional_scope, { mode: 'country' });
export const Country = mongoose.model('country', country_schema);
