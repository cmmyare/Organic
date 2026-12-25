import mongoose from 'mongoose';
import { name_collation } from '../constants/name_collation.js';
import { regional_scope } from '../utils/regional_scope.js';

const cents = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };

const delivery_zone_schema = new mongoose.Schema({
  unique_id: { type: String, required: true, unique: true, immutable: true, match: /^DLZ-[1-9]\d*$/ },
  city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true, immutable: true },
  name: { type: String, required: true, maxlength: 100 },
  description: { type: String, default: '', maxlength: 500 },
  boundary: {
    type: { type: String, enum: ['Polygon'], required: true },
    coordinates: { type: [[[Number]]], required: true },
  },
  delivery_fee_cents: cents,
  minimum_order_amount_cents: cents,
  is_free_delivery_enabled: { type: Boolean, default: false },
  free_delivery_minimum_cents: { type: Number, default: null, min: 1, validate: (value) => value === null || Number.isSafeInteger(value) },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  is_active: { type: Boolean, default: true },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'delivery_zones', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

delivery_zone_schema.index({ boundary: '2dsphere' });
delivery_zone_schema.index({ city_id: 1, name: 1 }, { unique: true, collation: name_collation });

delivery_zone_schema.plugin(regional_scope, { index: { created_at: -1 } });
export const DeliveryZone = mongoose.model('delivery_zone', delivery_zone_schema);
