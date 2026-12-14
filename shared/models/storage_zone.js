import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const storage_zone_schema = new mongoose.Schema(
  {
    warehouse_id: { type: mongoose.Schema.Types.ObjectId, ref: 'warehouse', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z0-9][A-Z0-9_-]{1,19}$/ },
    storage_type_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    description: { type: String, trim: true, default: null, maxlength: 500 },
    is_active: { type: Boolean, default: true },
  },
  { collection: 'storage_zones', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

storage_zone_schema.index({ warehouse_id: 1, code: 1 }, { unique: true });
storage_zone_schema.index({ storage_type_id: 1 });
storage_zone_schema.index({ code: 1 }, {
  unique: true, partialFilterExpression: { code: { $gte: 'STR-0', $lt: 'STR-:' } },
});

storage_zone_schema.plugin(regional_scope, { index: { warehouse_id: 1 } });
export const StorageZone = mongoose.model('storage_zone', storage_zone_schema);
