import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const warehouse_schema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z0-9][A-Z0-9_-]{1,19}$/ },
    address: { type: String, trim: true, default: null, maxlength: 300 },
    city: { type: String, trim: true, default: null, maxlength: 100 },
    city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', default: null },
    district_id: { type: mongoose.Schema.Types.ObjectId, ref: 'district', default: null },
    contact_name: { type: String, trim: true, default: null, maxlength: 100 },
    contact_phone: { type: String, trim: true, default: null, maxlength: 20 },
    description: { type: String, trim: true, default: null, maxlength: 500 },
    is_active: { type: Boolean, default: true },
  },
  { collection: 'warehouses', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

warehouse_schema.index({ code: 1 }, { unique: true });
warehouse_schema.index({ city_id: 1, is_active: 1, name: 1 });

warehouse_schema.plugin(regional_scope, { index: { city_id: 1 } });
export const Warehouse = mongoose.model('warehouse', warehouse_schema);
