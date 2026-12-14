import mongoose from 'mongoose';

const quantity = { type: Number, required: true, min: 1, validate: Number.isSafeInteger };

const product_schema = new mongoose.Schema(
  {
    name_en: { type: String, required: true, trim: true, maxlength: 120 },
    name_so: { type: String, required: true, trim: true, maxlength: 120 },
    sku: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z0-9][A-Z0-9_-]{1,39}$/ },
    category_id: { type: mongoose.Schema.Types.ObjectId, ref: 'category', required: true },
    selling_unit_id: { type: mongoose.Schema.Types.ObjectId, ref: 'unit', required: true },
    minimum_qty_base: quantity,
    increment_qty_base: quantity,
    description: { type: String, trim: true, default: null, maxlength: 1000 },
    image_key: { type: String, default: null, maxlength: 300 },
    low_stock_threshold_base: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    storage_guidance: { type: String, trim: true, default: null, maxlength: 500 },
    allow_one_time_order: { type: Boolean, default: true },
    allow_recurring_order: { type: Boolean, default: true },
    allow_business_order: { type: Boolean, default: true },
    allow_no_expiry: { type: Boolean, default: false },
    is_active: { type: Boolean, default: true },
    // Bumped inside every price-change transaction so two concurrent price changes for one product conflict and retry in order.
    price_revision: { type: Number, default: 0 },
  },
  { collection: 'products', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

product_schema.index({ sku: 1 }, { unique: true });
product_schema.index({ category_id: 1, is_active: 1 });
product_schema.index({ selling_unit_id: 1 });

export const Product = mongoose.model('product', product_schema);
