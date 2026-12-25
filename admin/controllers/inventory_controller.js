import mongoose from 'mongoose';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { InventoryBatch, batch_quality_statuses, batch_statuses } from '../../shared/models/inventory_batch.js';
import { StockMovement, movement_types } from '../../shared/models/stock_movement.js';
import { CustomerOrder } from '../../shared/models/customer_order.js';
import { InventoryOperation } from '../../shared/models/inventory_operation.js';
import { Admin } from '../../shared/models/admin.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Category } from '../../shared/models/category.js';
import { Product } from '../../shared/models/product.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';
import { expiry_states, inventory_balances } from '../../shared/services/inventory.js';
import { inventory_actions } from './inventory_operation_controller.js';

const batch_search_fields = { unique_id: 'Batch ID', product_name: 'Product', sku: 'SKU' };
const overview_search_fields = { 'product.name_en': 'Product', 'product.sku': 'SKU' };
const expiry_filters = [['valid', 'Valid'], ['soon', 'Expiring Soon'], ['expired', 'Expired'], ['missing', 'No expiry date']];
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;

export async function inventory_list(req, res) {
  const overview = req.route.path === '/stock_overview';
  const quality_hold = req.route.path === '/quality_hold_list';
  const expiry_monitoring = req.route.path === '/expiry_monitoring';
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
  if (typeof input.currency === 'string' && /^[A-Z]{3}$/.test(input.currency)) {
    filters.currency = input.currency;
    joined_filter.currency = input.currency;
  }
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
    const expiry = expiry_filters.findIndex(([value]) => value === input.expiry);
    if (expiry >= 0) {
      filters.expiry = input.expiry;
      joined_filter.expiry_state = expiry;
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
  if (quality_hold) {
    filter.quality_status = 1;
    filter.status = 0;
  }
  if (expiry_monitoring || quality_hold) filter.quantity_on_hand_base = { $gt: 0 };
  if (filters.q) {
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const fields = filters.search_by ? [filters.search_by] : Object.keys(search_fields);
    joined_filter.$or = fields.map((field) => ({ [field]: pattern }));
  }
  const pipeline = [{ $match: filter }, ...inventory_balances(now), { $match: joined_filter }];
  if (overview) {
    pipeline.push({
      $group: {
        _id: { product_id: '$product_id', city_id: '$city_id', warehouse_id: '$warehouse_id', currency: '$currency' },
        product: { $first: '$product' }, city: { $first: '$city' }, warehouse: { $first: '$warehouse' },
        unit_code: { $first: '$selling_unit_code' }, unit_factor: { $first: '$selling_conversion_factor' },
        on_hand: { $sum: '$quantity_on_hand_base' }, available: { $sum: '$available' }, reserved: { $sum: '$reserved_quantity_base' },
        accepted: { $sum: { $cond: [{ $eq: ['$quality_status', 0] }, '$quantity_on_hand_base', 0] } },
        hold: { $sum: { $cond: [{ $eq: ['$quality_status', 1] }, '$quantity_on_hand_base', 0] } },
        expired_qty: { $sum: { $cond: [{ $eq: ['$expiry_state', 2] }, '$quantity_on_hand_base', 0] } },
        expiring_soon: { $sum: { $cond: [{ $eq: ['$expiry_state', 1] }, '$quantity_on_hand_base', 0] } },
        active_batches: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 0] }, { $gt: ['$quantity_on_hand_base', 0] }] }, 1, 0] } },
        next_expiry: { $min: { $cond: [{ $gt: ['$available', 0] }, '$expiry_date', null] } },
        no_expiry_batches: { $sum: { $cond: [{ $and: [{ $gt: ['$quantity_on_hand_base', 0] }, { $eq: [{ $ifNull: ['$expiry_date', null] }, null] }] }, 1, 0] } },
        stock_value_cents: { $sum: '$remaining_cost_cents' },
      },
    },
    { $lookup: { from: 'units', localField: 'product.selling_unit_id', foreignField: '_id', as: 'unit' } },
    { $set: { unit: { $first: '$unit' } } },
    { $sort: { 'product.name_en': 1, 'city.name_en': 1, 'warehouse.name': 1, '_id.product_id': 1, '_id.city_id': 1, '_id.warehouse_id': 1, '_id.currency': 1 } });
  } else if (expiry_monitoring) pipeline.push({ $sort: { expiry_state: -1, expiry_cutoff: 1, received_at: 1, _id: 1 } });
  else pipeline.push({ $sort: { received_at: -1, _id: -1 } });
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
  if (quality_hold) title = 'Quality Hold';
  if (expiry_monitoring) title = 'Expiry Monitoring';
  return res.render('inventory/inventory_list', {
    title, base_url: req.route.path, overview, quality_hold, rows: result.rows, total, page, pages: Math.max(1, Math.ceil(total / 20)),
    filters, search_fields, cities, warehouses, zones, categories, products, expiry_filters, expiry_states, batch_quality_statuses, batch_statuses, inventory_actions,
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
  const [receipt, movements, inspections, source_batch] = await Promise.all([
    StockReceipt.findById(batch.stock_receipt_id).select('unique_id purchase_id supplier_name received_by_name').lean(),
    StockMovement.find({ batch_id: batch._id }).select('unique_id movement_type quantity_base reserved_after_base created_at').sort('created_at').lean(),
    InventoryOperation.find({ batch_id: batch._id, operation_type: 2 }).select('unique_id approved_quantity_base rejected_quantity_base uninspected_quantity_base created_at').sort('created_at').lean(),
    batch.source_batch_id && InventoryBatch.findById(batch.source_batch_id).select('unique_id').lean(),
  ]);
  return res.render('inventory/inventory_batch_details', {
    title: 'Inventory Batch Details', active_url: '/inventory_batch_list', batch, receipt, movements, inspections, source_batch,
    batch_quality_statuses, batch_statuses, movement_types, expiry_states,
  });
}

export async function inventory_history(req, res) {
  const base_url = req.route.path;
  const movement_history = base_url === '/stock_movement_list';
  const index = inventory_actions.findIndex((action) => action.list === base_url || (base_url === '/quality_inspection_list' && action.counter === 'quality_inspection'));
  const action = inventory_actions[index];
  let input = req.query;
  if (req.method === 'POST') input = req.body ?? {};
  const filter = {};
  const filters = { ...geography_filter(input, filter, true), city_id: '', warehouse_id: '', storage_zone_id: '', from_date: '', to_date: '', search_by: '',
    movement_type: '', q: String(input.q ?? '').trim().slice(0, 100) };
  for (const field of ['city_id', 'warehouse_id', 'storage_zone_id']) {
    if (!mongoose.isObjectIdOrHexString(input[field])) continue;
    filters[field] = input[field];
    filter[field] = new mongoose.Types.ObjectId(input[field]);
  }
  for (const [field, operator] of [['from_date', '$gte'], ['to_date', '$lt']]) {
    if (typeof input[field] !== 'string' || !date_pattern.test(input[field])) continue;
    let date = business_time_to_utc(input[field], req.app.locals.timezone);
    if (!date) continue;
    if (field === 'to_date') date = business_time_to_utc(new Date(Date.parse(input[field]) + 86400000).toISOString().slice(0, 10), req.app.locals.timezone);
    if (!date) continue;
    filters[field] = input[field];
    filter.created_at ??= {};
    filter.created_at[operator] = date;
  }
  if (!movement_history) filter.operation_type = index;
  else if (typeof input.movement_type === 'string' && /^\d$/.test(input.movement_type) && Object.hasOwn(movement_types, input.movement_type)) {
    filters.movement_type = input.movement_type;
    filter.movement_type = Number(input.movement_type);
  }
  const search_fields = { unique_id: 'ID', batch_code: 'Batch ID', product_name: 'Product', sku: 'SKU' };
  if (index === 0 || index === 1) search_fields.reason_name = 'Reason';
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  const pipeline = [{ $match: filter }];
  if (movement_history) pipeline.push(
    { $lookup: { from: 'inventory_batches', localField: 'batch_id', foreignField: '_id', as: 'batch', let: {
      country: { $ifNull: ['$country_id', null] }, region: { $ifNull: ['$region_id', null] },
    }, pipeline: [{ $match: { $expr: { $and: [
      { $eq: [{ $ifNull: ['$country_id', null] }, '$$country'] }, { $eq: [{ $ifNull: ['$region_id', null] }, '$$region'] },
    ] } } }, { $project: { unique_id: 1, product_name: 1, sku: 1, selling_unit_code: 1, selling_conversion_factor: 1, total_cost_cents: 1, currency: 1 } }] } },
    { $set: { batch: { $first: '$batch' } } },
    { $set: { batch_code: '$batch.unique_id', product_name: '$batch.product_name', sku: '$batch.sku',
      selling_unit_code: '$batch.selling_unit_code', selling_conversion_factor: '$batch.selling_conversion_factor' } });
  if (filters.q) {
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const fields = filters.search_by ? [filters.search_by] : Object.keys(search_fields);
    pipeline.push({ $match: { $or: fields.map((field) => ({ [field]: pattern })) } });
  }
  let page = Number.parseInt(input.page, 10);
  if (!Number.isSafeInteger(page) || page < 1) page = 1;
  page = Math.min(page, 100000);
  pipeline.push({ $sort: { created_at: -1, _id: -1 } }, { $facet: { rows: [{ $skip: (page - 1) * 20 }, { $limit: 20 }], count: [{ $count: 'total' }] } });
  let model = InventoryOperation;
  if (movement_history) model = StockMovement;
  const [[result], cities, warehouses, zones, geography] = await Promise.all([
    model.aggregate(pipeline).allowDiskUse(true), City.find().select('name_en country_id region_id').sort('name_en').lean(),
    Warehouse.find().select('name city_id country_id region_id').sort('name').lean(), StorageZone.find().select('name warehouse_id').sort('name').lean(), geography_options(),
  ]);
  const titles = ['Stock Adjustments', 'Wastage', 'Quality Inspections', 'Storage Transfers'];
  const total = result.count[0]?.total ?? 0;
  let title = titles[index];
  let details_url = action?.details;
  if (movement_history) {
    title = 'Stock Movements';
    details_url = '/stock_movement_details';
  }
  return res.render('inventory/history_list', { title, active_url: action?.list ?? base_url, base_url, filters, search_fields, rows: result.rows, cities, warehouses, zones, geography,
    movement_history, movement_types, details_url, page, pages: Math.max(1, Math.ceil(total / 20)), total });
}

export async function inventory_history_details(req, res) {
  const path = req.route.path;
  const movement = path === '/stock_movement_details';
  const index = inventory_actions.findIndex((action) => action.details === path);
  const action = inventory_actions[index];
  const id = req.body?.id;
  let row;
  if (mongoose.isObjectIdOrHexString(id)) {
    if (movement) row = await StockMovement.findById(id).lean();
    else row = await InventoryOperation.findOne({ _id: id, operation_type: index }).lean();
  }
  if (!row) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Inventory record not found.' });
  const [batch, city, warehouse, zone, destination, actor, receipt, operation, order] = await Promise.all([
    InventoryBatch.findById(row.batch_id).select('unique_id product_name sku selling_unit_code selling_conversion_factor total_cost_cents currency').lean(),
    City.findById(row.city_id).select('name_en timezone').lean(), Warehouse.findById(row.warehouse_id).select('name').lean(),
    StorageZone.findById(row.storage_zone_id).select('name').lean(), row.destination_zone_id && StorageZone.findById(row.destination_zone_id).select('name').lean(),
    movement && Admin.findById(row.performed_by).select('name').lean(),
    movement && row.reference_type === 'stock_receipt' && StockReceipt.findById(row.reference_id).select('unique_id currency').lean(),
    movement && row.reference_type === 'inventory_operation' && InventoryOperation.findById(row.reference_id).select('unique_id operation_type').lean(),
    movement && row.reference_type === 'customer_order' && CustomerOrder.findById(row.reference_id).select('unique_id').lean(),
  ]);
  let title = 'Stock Movement Details';
  let list_url = '/stock_movement_list';
  if (action) {
    title = ['Stock Adjustment Details', 'Wastage Details', 'Quality Inspection Details', 'Storage Transfer Details'][index];
    list_url = action.list;
    if (index === 2) list_url = '/quality_inspection_list';
  }
  return res.render('inventory/history_details', { title, active_url: action?.list ?? list_url, list_url, row, batch, city, warehouse, zone,
    destination, actor, receipt, operation, order, movement, movement_types, inventory_actions });
}
