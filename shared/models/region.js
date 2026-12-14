import mongoose from 'mongoose';
import { name_collation } from '../constants/name_collation.js';
import { regional_scope } from '../utils/regional_scope.js';

const region_schema = new mongoose.Schema({
 unique_id: { type: String, required: true, unique: true, immutable: true },
 country_id: { type: mongoose.Schema.Types.ObjectId, ref: 'country', required: true },
 name_en: { type: String, required: true, maxlength: 100 },
 name_so: { type: String, required: true, maxlength: 100 },
 code: { type: String, required: true, match: /^[A-Z][A-Z0-9_-]{1,19}$/ },
 description: { type: String, maxlength: 500 },
 is_active: { type: Boolean, default: true },
 created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
 updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'regions', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

region_schema.index({ country_id: 1, code: 1 }, { unique: true });
region_schema.index({ country_id: 1, name_en: 1 }, { unique: true, collation: name_collation });
region_schema.index({ country_id: 1, name_so: 1 }, { unique: true, collation: name_collation });
region_schema.plugin(regional_scope, { mode: 'region_definition' });
export const Region = mongoose.model('region', region_schema);
