import mongoose from 'mongoose';

const admin_schema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email_normalized: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    phone: { type: String, trim: true, default: null, maxlength: 20 },
    password: { type: String, required: true, select: false }, // admin@2020
    type: { type: Number, enum: [0, 1], required: true, default: 1 },
    country_id: { type: mongoose.Schema.Types.ObjectId, ref: 'country', default: null },
    region_id: { type: mongoose.Schema.Types.ObjectId, ref: 'region', default: null },
    can_view_all_regions: { type: Boolean, default: false },
    url_array: [{ type: mongoose.Schema.Types.ObjectId, ref: "menu" }],
    additional_url_array: [
      { type: mongoose.Schema.Types.ObjectId, ref: "menu" },
    ],
    is_active: { type: Boolean, default: true },
    auth_version: { type: Number, default: 1 },
    last_login_at: { type: Date, default: null },
  },
  {
    collection: "admins",
    timestamps: { createdAt: "created_at", updatedAt: "updated_at" },
  },
);

admin_schema.index({ region_id: 1, created_at: -1 });
export const Admin = mongoose.model('admin', admin_schema);
