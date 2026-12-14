import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const product_price_schema = new mongoose.Schema(
  {
    product_id: { type: mongoose.Schema.Types.ObjectId, ref: 'product', required: true },
    city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true },
    price_type: { type: String, enum: ['RETAIL', 'WHOLESALE'], required: true },
    amount_cents: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    previous_amount_cents: { type: Number, default: null, validate: (value) => value === null || Number.isSafeInteger(value) },
    currency: { type: String, enum: ['USD'], default: 'USD', required: true },
    effective_from: { type: Date, required: true },
    effective_to: { type: Date, default: null },
    changed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin', required: true },
    change_reason: { type: String, trim: true, required: true, maxlength: 300 },
  },
  { collection: 'product_prices', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

product_price_schema.index({ product_id: 1, city_id: 1, price_type: 1, effective_from: 1 }, { unique: true });
product_price_schema.index({ product_id: 1, city_id: 1, price_type: 1 }, { unique: true, partialFilterExpression: { effective_to: { $type: 'null' } } });
product_price_schema.index({ city_id: 1, price_type: 1, effective_from: -1 });
product_price_schema.index({ created_at: -1 });

product_price_schema.plugin(regional_scope, { index: { city_id: 1, product_id: 1 } });
export const ProductPrice = mongoose.model('product_price', product_price_schema);
