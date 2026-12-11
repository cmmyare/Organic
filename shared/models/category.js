import mongoose from 'mongoose';
import { name_collation } from '../constants/name_collation.js';

const category_schema = new mongoose.Schema(
  {
    name_en: { type: String, required: true, trim: true, maxlength: 100 },
    name_so: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, default: null, maxlength: 500 },
    sort_order: { type: Number, default: 0 },
    is_active: { type: Boolean, default: true },
  },
  { collection: 'categories', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

category_schema.index({ name_en: 1 }, { unique: true, collation: name_collation });
category_schema.index({ name_so: 1 }, { unique: true, collation: name_collation });
category_schema.index({ is_active: 1, sort_order: 1 });

export const Category = mongoose.model('category', category_schema);
