import mongoose from 'mongoose';
import { regional_scope } from '../utils/regional_scope.js';

const district_id = { type: mongoose.Schema.Types.ObjectId, ref: 'district', required: true, immutable: true };

const delivery_route_schema = new mongoose.Schema({
  city_id: { type: mongoose.Schema.Types.ObjectId, ref: 'city', required: true, immutable: true },
  source_district_id: district_id,
  destination_district_id: district_id,
  delivery_fee_cents: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
  is_active: { type: Boolean, default: true },
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'admin' },
}, { collection: 'delivery_routes', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

delivery_route_schema.index({ city_id: 1, source_district_id: 1, destination_district_id: 1 }, { unique: true });

delivery_route_schema.plugin(regional_scope, { index: { city_id: 1 } });
export const DeliveryRoute = mongoose.model('delivery_route', delivery_route_schema);
