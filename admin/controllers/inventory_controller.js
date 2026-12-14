import mongoose from 'mongoose';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { InventoryBatch, batch_quality_statuses, batch_statuses } from '../../shared/models/inventory_batch.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Category } from '../../shared/models/category.js';
import { Product } from '../../shared/models/product.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';

const batch_search_fields = { unique_id: 'Batch ID', product_name: 'Product', sku: 'SKU' };
const overview_search_fields = { 'product.name_en': 'Product', 'product.sku': 'SKU' };
const expiry_filters = [['valid', 'Unexpired with date'], ['expired', 'Expired'], ['missing', 'No expiry date']];
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;

function inventory_balances(now) {
  const locations = [];
  for (const [from, localField, as] of [['cities', 'city_id', 'city'], ['warehouses', 'warehouse_id', 'warehouse'], ['storage_zones', 'storage_zone_id', 'zone']]) {
    locations.push({ $lookup: { from, localField, foreignField: '_id', as, let: {
      country: { $ifNull: ['$country_id', null] }, region: { $ifNull: ['$region_id', null] },
    }, pipeline: [{ $match: { $expr: { $and: [
      { $eq: [{ $ifNull: ['$country_id', null] }, '$$country'] }, { $eq: [{ $ifNull: ['$region_id', null] }, '$$region'] },
    ] } } }] } });
  }
  return [
    ...locations,
    { $lookup: { from: 'products', localField: 'product_id', foreignField: '_id', as: 'product' } },
    { $set: { city: { $first: '$city' }, warehouse: { $first: '$warehouse' }, zone: { $first: '$zone' }, product: { $first: '$product' } } },
    { $set: { expired: { $and: [{ $ne: [{ $ifNull: ['$expires_at', null] }, null] }, { $lte: ['$expires_at', now] }] } } },
    { $set: {
      available: { $cond: [{ $and: [
        { $eq: ['$quality_status', 0] }, { $eq: ['$status', 0] }, { $not: ['$expired'] },
        { $eq: ['$city.is_active', true] }, { $eq: ['$warehouse.is_active', true] }, { $eq: ['$zone.is_active', true] },
        { $eq: ['$warehouse.city_id', '$city_id'] }, { $eq: ['$zone.warehouse_id', '$warehouse_id'] },
      ] }, { $max: [0, { $subtract: ['$quantity_on_hand_base', '$reserved_quantity_base'] }] }, 0] },
    } },
  ];
}

export async function inventory_list(req, res) {
  const overview = req.path === '/stock_overview';
  let input = req.query;
  if (req.method === 'POST') input = req.body ?? {};
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', city_id: '', warehouse_id: '', storage_zone_id: '',
    category_id: '', product_id: '', quality_status: '', status: '', expiry: '', from_date: '', to_date: '' };
  let search_fields = batch_search_fields;
  if (overview) search_fields = overview_search_fields;
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  const filter = {};
  Object.assign(filters, geography_filter(input, filter, true));
  const joined_filter = {};
  for (const field of ['city_id', 'warehouse_id', 'storage_zone_id', 'category_id', 'product_id']) {
    if (overview && field === 'storage_zone_id') continue;
    if (typeof input[field] !== 'string' || !mongoose.isValidObjectId(input[field])) continue;
    filters[field] = input[field];
    const id = new mongoose.Types.ObjectId(input[field]);
    if (field === 'category_id') joined_filter['product.category_id'] = id;
    else filter[field] = id;
  }
  const now = new Date();
  if (!overview) {
    for (const [field, states] of [['quality_status', ['0', '1']], ['status', ['0', '1', '2']]]) {
      if (states.includes(input[field])) {
        filters[field] = input[field];
        filter[field] = Number(input[field]);
      }
    }
    if (expiry_filters.some(([value]) => value === input.expiry)) {
      filters.expiry = input.expiry;
      if (input.expiry === 'missing') filter.expires_at = null;
      if (input.expiry === 'expired') filter.expires_at = { $lte: now };
      if (input.expiry === 'valid') filter.expires_at = { $gt: now };
    }
    for (const [name, operator] of [['from_date', '$gte'], ['to_date', '$lt']]) {
      if (typeof input[name] !== 'string' || !date_pattern.test(input[name])) continue;
      let date = business_time_to_utc(input[name], req.app.locals.timezone);
      if (!date) continue;
      if (name === 'to_date') {
        const next_day = new Date(Date.parse(input[name]) + 86400000).toISOString().slice(0, 10);
        date = business_time_to_utc(next_day, req.app.locals.timezone);
        if (!date) continue;
      }
      filters[name] = input[name];
      filter.received_at ??= {};
      filter.received_at[operator] = date;
    }
  }
  if (filters.q) {
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const fields = filters.search_by ? [filters.search_by] : Object.keys(search_fields);
    joined_filter.$or = fields.map((field) => ({ [field]: pattern }));
  }
  const pipeline = [{ $match: filter }, ...inventory_balances(now), { $match: joined_filter }];
  if (overview) {
    pipeline.push({
      $group: {
        _id: { product_id: '$product_id', city_id: '$city_id', warehouse_id: '$warehouse_id' },
        product: { $first: '$product' }, city: { $first: '$city' }, warehouse: { $first: '$warehouse' },
        unit_code: { $first: '$selling_unit_code' }, unit_factor: { $first: '$selling_conversion_factor' },
        on_hand: { $sum: '$quantity_on_hand_base' }, available: { $sum: '$available' }, reserved: { $sum: '$reserved_quantity_base' },
        hold: { $sum: { $cond: [{ $eq: ['$quality_status', 1] }, '$quantity_on_hand_base', 0] } },
        expired_qty: { $sum: { $cond: ['$expired', '$quantity_on_hand_base', 0] } },
        active_batches: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 0] }, { $gt: ['$quantity_on_hand_base', 0] }] }, 1, 0] } },
        next_expiry: { $min: { $cond: [{ $gt: ['$available', 0] }, '$expiry_date', null] } },
        no_expiry_batches: { $sum: { $cond: [{ $and: [{ $gt: ['$quantity_on_hand_base', 0] }, { $eq: [{ $ifNull: ['$expiry_date', null] }, null] }] }, 1, 0] } },
        stock_value_cents: { $sum: '$remaining_cost_cents' },
      },
    },
    { $lookup: { from: 'units', localField: 'product.selling_unit_id', foreignField: '_id', as: 'unit' } },
    { $set: { unit: { $first: '$unit' } } },
    { $sort: { 'product.name_en': 1, 'city.name_en': 1, 'warehouse.name': 1, '_id.product_id': 1, '_id.city_id': 1, '_id.warehouse_id': 1 } });
  } else pipeline.push({ $sort: { received_at: -1, _id: -1 } });
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  pipeline.push({ $facet: { rows: [{ $skip: (page - 1) * 20 }, { $limit: 20 }], count: [{ $count: 'total' }] } });
  const [[result], cities, warehouses, zones, categories, products] = await Promise.all([
    InventoryBatch.aggregate(pipeline).allowDiskUse(true), City.find().select('name_en country_id region_id').sort('name_en').lean(),
    Warehouse.find().select('name city_id country_id region_id').sort('name').lean(), overview ? [] : StorageZone.find().select('name warehouse_id').sort('name').lean(),
    Category.find().select('name_en').sort('name_en').lean(), Product.find().select('name_en category_id sku').sort('name_en').lean(),
  ]);
  const total = result.count[0]?.total ?? 0;
  let title = 'Inventory Batches';
  if (overview) title = 'Stock Overview';
  return res.render('inventory/inventory_list', {
    title, base_url: req.path, overview, rows: result.rows, total, page, pages: Math.max(1, Math.ceil(total / 20)),
    filters, search_fields, cities, warehouses, zones, categories, products, expiry_filters, batch_quality_statuses, batch_statuses,
    category_names: new Map(categories.map((category) => [String(category._id), category.name_en])), geography: await geography_options(),
  });
}

export async function inventory_batch_details(req, res) {
  const id = req.body?.id;
  let batch;
  if (typeof id === 'string' && mongoose.isValidObjectId(id)) {
    [batch] = await InventoryBatch.aggregate([{ $match: { _id: new mongoose.Types.ObjectId(id) } }, ...inventory_balances(new Date())]);
  }
  if (!batch) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Inventory batch not found.' });
  const [receipt, movements] = await Promise.all([
    StockReceipt.findById(batch.stock_receipt_id).select('unique_id purchase_id supplier_name received_by_name').lean(),
    StockMovement.find({ batch_id: batch._id }).select('unique_id movement_type quantity_base created_at').sort('created_at').lean(),
  ]);
  return res.render('inventory/inventory_batch_details', {
    title: 'Inventory Batch Details', active_url: '/inventory_batch_list', batch, receipt, movements, batch_quality_statuses, batch_statuses,
  });
}
