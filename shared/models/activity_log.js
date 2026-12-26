import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const activity_log_schema = new mongoose.Schema(
  {
    admin_id: { type: mongoose.Schema.Types.ObjectId, ref: 'admin', required: true },
    admin_name: { type: String, default: null },
    action: { type: String, required: true, maxlength: 50 },
    target_type: { type: String, enum: ['admin', 'menu', 'category', 'unit', 'warehouse', 'storage_zone', 'product', 'product_price', 'country', 'region', 'city', 'supplier', 'purchase_order', 'stock_receipt', 'inventory_batch', 'inventory_operation', 'customer', 'customer_address', 'delivery_zone', 'customer_order', 'district', 'delivery_route'], required: true },
    target_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    request_id: { type: String, default: null },
  },
  { collection: 'activity_logs', timestamps: { createdAt: 'created_at', updatedAt: false } },
);

activity_log_schema.index({ created_at: -1 });
activity_log_schema.index({ target_id: 1, created_at: -1 });

activity_log_schema.plugin(regional_scope, { index: { created_at: -1 } });
export const ActivityLog = mongoose.model('activity_log', activity_log_schema);
