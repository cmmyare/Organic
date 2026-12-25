import mongoose from 'mongoose';
import { InventoryBatch } from '../models/inventory_batch.js';

export const expiry_states = ['Valid', 'Expiring Soon', 'Expired', 'No expiry date'];

export function proportional_inventory_cost(quantity, on_hand, cost_cents) {
  if (quantity === on_hand) return cost_cents;
  const divisor = BigInt(on_hand);
  return Number((BigInt(quantity) * BigInt(cost_cents) + divisor / 2n) / divisor);
}

export function inventory_balances(now) {
  const locations = [];
  for (const [from, localField, as] of [['cities', 'city_id', 'city'], ['warehouses', 'warehouse_id', 'warehouse'], ['storage_zones', 'storage_zone_id', 'zone']]) {
    locations.push({ $lookup: { from, localField, foreignField: '_id', as, let: {
      country: { $ifNull: ['$country_id', null] }, region: { $ifNull: ['$region_id', null] },
    }, pipeline: [{ $match: { $expr: { $and: [
      { $eq: [{ $ifNull: ['$country_id', null] }, '$$country'] }, { $eq: [{ $ifNull: ['$region_id', null] }, '$$region'] },
    ] } } }] } });
  }
  const timezone = { $ifNull: ['$city.timezone', 'UTC'] };
  const expiry_day = { $dateFromString: { dateString: { $dateToString: { date: '$expiry_date', format: '%Y-%m-%d', timezone: 'UTC' } }, timezone } };
  return [
    ...locations,
    { $lookup: { from: 'products', localField: 'product_id', foreignField: '_id', as: 'product' } },
    { $set: { city: { $first: '$city' }, warehouse: { $first: '$warehouse' }, zone: { $first: '$zone' }, product: { $first: '$product' },
      legacy_purchase_id: { $cond: [{ $eq: [{ $ifNull: ['$currency', null] }, null] }, '$purchase_order_id', null] } } },
    { $lookup: { from: 'purchase_orders', localField: 'legacy_purchase_id', foreignField: '_id', as: 'purchase_currency', let: {
      country: { $ifNull: ['$country_id', null] }, region: { $ifNull: ['$region_id', null] },
    }, pipeline: [{ $match: { $expr: { $and: [
      { $eq: [{ $ifNull: ['$country_id', null] }, '$$country'] }, { $eq: [{ $ifNull: ['$region_id', null] }, '$$region'] },
    ] } } }, { $project: { currency: 1 } }] } },
    { $set: { currency: { $ifNull: ['$currency', { $first: '$purchase_currency.currency' }, 'USD'] },
      expiry_cutoff: { $dateAdd: { startDate: expiry_day, unit: 'day', amount: 1, timezone } } } },
    { $unset: ['legacy_purchase_id', 'purchase_currency'] },
    { $set: { expiry_state: { $switch: { branches: [
      { case: { $eq: ['$expiry_cutoff', null] }, then: 3 },
      { case: { $lte: ['$expiry_cutoff', now] }, then: 2 },
      { case: { $and: [{ $gt: ['$city.expiry_warning_days', 0] }, { $lte: [
        { $dateDiff: { startDate: now, endDate: expiry_day, unit: 'day', timezone } }, '$city.expiry_warning_days',
      ] }] }, then: 1 },
    ], default: 0 } } } },
    { $set: {
      is_sellable: { $and: [
        { $eq: ['$quality_status', 0] }, { $eq: ['$status', 0] }, { $ne: ['$expiry_state', 2] },
        { $or: [{ $ne: ['$expiry_state', 3] }, { $eq: ['$product.allow_no_expiry', true] }] },
        { $eq: ['$product.is_active', true] },
        { $eq: ['$city.is_active', true] }, { $eq: ['$warehouse.is_active', true] }, { $eq: ['$zone.is_active', true] },
        { $eq: ['$warehouse.city_id', '$city_id'] }, { $eq: ['$zone.warehouse_id', '$warehouse_id'] },
      ] },
    } },
    { $set: { available: { $cond: ['$is_sellable', { $max: [0, { $subtract: ['$quantity_on_hand_base', '$reserved_quantity_base'] }] }, 0] } } },
  ];
}

export async function select_fefo_batches({ product_id, city_id, warehouse_id, now = new Date(), session }) {
  const filter = { status: 0, quality_status: 0, quantity_on_hand_base: { $gt: 0 } };
  for (const [field, id] of Object.entries({ product_id, city_id, warehouse_id })) {
    const ids = [id].flat();
    if (!ids.length || !ids.every((value) => mongoose.isObjectIdOrHexString(value))) return [];
    filter[field] = { $in: ids.map((value) => new mongoose.Types.ObjectId(value)) };
  }
  const query = InventoryBatch.aggregate([
    { $match: filter }, ...inventory_balances(now), { $match: { available: { $gt: 0 } } },
    { $set: { expiry_state_missing: { $eq: ['$expiry_state', 3] } } },
    { $sort: { expiry_state_missing: 1, expiry_cutoff: 1, received_at: 1, _id: 1 } },
    { $project: { _id: 1, unique_id: 1, product_id: 1, available: 1, revision: { $ifNull: ['$revision', 0] }, expiry_date: 1, received_at: 1 } },
  ]);
  if (session) query.session(session);
  return query;
}
