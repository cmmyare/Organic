import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';

export const regional_context = new AsyncLocalStorage();

export function regional_fields(record) {
 return { country_id: record?.country_id ?? null, region_id: record?.region_id ?? null };
}

export function regional_scope(schema, { mode = 'region', index } = {}) {
 if (index) {
   schema.add({
     country_id: { type: mongoose.Schema.Types.ObjectId, ref: 'country' },
     region_id: { type: mongoose.Schema.Types.ObjectId, ref: 'region' },
   });
   schema.index({ region_id: 1, ...index });
 }

 function mandatory_filter() {
   const scope = regional_context.getStore();
   if (!scope || scope.global) return null;
   if (!scope.region_id || !scope.country_id) return { _id: { $exists: false } };
   if (mode === 'country') return { _id: scope.country_id };
   if (mode === 'region_definition') return { _id: scope.region_id, country_id: scope.country_id };
   if (mode === 'supplier') return { city_ids: { $in: scope.city_ids } };
   return { region_id: scope.region_id, country_id: scope.country_id };
 }

 schema.pre(['find', 'findOne', 'countDocuments', 'distinct', 'updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete'], function () {
   const mandatory = mandatory_filter();
   if (mandatory) this.setQuery({ $and: [this.getFilter(), mandatory] });
 });
 schema.pre('aggregate', function () {
   const mandatory = mandatory_filter();
   if (mandatory) this.pipeline().unshift({ $match: mandatory });
 });
}
