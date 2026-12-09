import mongoose from 'mongoose';

const unit_schema = new mongoose.Schema(
  {
    name_en: { type: String, required: true, trim: true, maxlength: 50 },
    name_so: { type: String, required: true, trim: true, maxlength: 50 },
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z][A-Z0-9_]{0,9}$/ },
    unit_type: { type: String, enum: ['COUNT', 'WEIGHT'], required: true },
    allow_decimal: { type: Boolean, default: false },
    base_unit: { type: String, enum: ['piece', 'gram'], required: true },
    conversion_factor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    is_active: { type: Boolean, default: true },
  },
  { collection: 'units', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

unit_schema.index({ code: 1 }, { unique: true });

export const Unit = mongoose.model('unit', unit_schema);
