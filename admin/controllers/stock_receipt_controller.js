import mongoose from 'mongoose';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { createHash, randomUUID } from 'node:crypto';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt, receipt_statuses } from '../../shared/models/stock_receipt.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Product } from '../../shared/models/product.js';
import { Unit } from '../../shared/models/unit.js';
import { purchase_statuses } from '../../shared/constants/procurement.js';
import { parse_scaled_decimal } from '../../shared/services/procurement.js';
import { business_time_to_utc, utc_to_business_input } from '../../shared/utils/business_time.js';

const search_fields = { unique_id: 'Receipt ID', purchase_id: 'Purchase ID', supplier_name: 'Supplier', 'items.sku': 'Item SKU' };
const quantity_pattern = /^\d+(?:\.\d+)?$/;
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;
const idempotency_pattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const input_fields = ['purchase_order_item_id', 'received_purchase_quantity', 'actual_quantity', 'accepted_quantity',
  'hold_quantity', 'rejected_quantity', 'accepted_storage_zone_id', 'hold_storage_zone_id', 'harvest_date', 'expiry_date', 'quality_notes'];

async function receiving_items(order, session) {
  const items = [];
  for (const [index, item] of order.items.entries()) {
    const data = { ...item };
    if (!data._id) {
      // Old purchase items had no ObjectId. Generate the same ID until the first receipt persists it.
      const hex = createHash('sha256').update(String(order._id) + ':' + index).digest('hex').slice(0, 24);
      data._id = new mongoose.Types.ObjectId(hex);
    }
    data.received_purchase_quantity_base ??= 0;
    data.purchase_factor = data.purchase_conversion_factor;
    if (data.purchase_unit_type === 'COUNT') {
      data.purchase_factor = data.ordered_quantity_base / Number(data.ordered_quantity);
    }
    if (!data.selling_unit_id || !data.selling_unit_type || !data.selling_conversion_factor) {
      let unit;
      if (data.selling_unit_id) unit = await Unit.findById(data.selling_unit_id).session(session).select('unit_type conversion_factor code').lean();
      else if (data.selling_unit_code) {
        unit = await Unit.findOne({ code: data.selling_unit_code }).session(session).select('unit_type conversion_factor code').lean();
      }
      data.selling_unit_id ??= unit?._id;
      data.selling_unit_type ??= unit?.unit_type;
      data.selling_unit_code ??= unit?.code;
      data.selling_conversion_factor ??= unit?.conversion_factor;
    }
    data.can_receive = Boolean(data.selling_unit_id && data.selling_unit_type && data.selling_conversion_factor && Number.isSafeInteger(data.purchase_factor) && data.purchase_factor > 0);
    data.direct_weight = data.purchase_unit_type === 'WEIGHT' && data.selling_unit_type === 'WEIGHT';
    data.same_count = data.purchase_unit_type === 'COUNT' && String(data.purchase_unit_id) === String(data.selling_unit_id);
    items.push(data);
  }
  return items;
}

function prorate(total, through, whole) {
  return Number((BigInt(total) * BigInt(through) * 2n + BigInt(whole)) / (2n * BigInt(whole)));
}

export async function receive_stock(req, res) {
  const id = req.body?.id;
  const order = typeof id === 'string' && mongoose.isValidObjectId(id) && await PurchaseOrder.findById(id).lean();
  if (!order) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Purchase order not found.' });
  if (![1, 2].includes(order.status)) {
    return res.status(409).render('pages/error', { title: 'Receive Stock', status: 409, message: 'This purchase cannot receive stock.' });
  }
  const location = regional_fields(order);
  const city = await City.findOne({ _id: order.city_id, is_active: true, ...location }).select('storage_types timezone').lean();
  const warehouse = city && location.region_id && await Warehouse.exists({ _id: order.warehouse_id, city_id: city._id, is_active: true, ...location });
  if (!warehouse) {
    return res.status(409).render('pages/error', { title: 'Receive Stock', status: 409, message: 'The destination must be an active warehouse in the purchase city.' });
  }
  const types = new Map();
  for (const type of city.storage_types) if (type.is_active) types.set(String(type._id), type.name);
  const zones = await StorageZone.find({ warehouse_id: order.warehouse_id, is_active: true, storage_type_id: { $in: [...types.keys()] }, ...location })
    .select('name code storage_type_id').sort({ name: 1 }).lean();
  for (const zone of zones) zone.type_name = types.get(String(zone.storage_type_id));
  const items = await receiving_items(order, null);
  return res.render('stock_receipt/receive_stock', {
    title: 'Receive Stock', active_url: '/purchase_order_list', order, items, zones, purchase_statuses,
    received_at: utc_to_business_input(new Date(), city.timezone), idempotency_key: randomUUID(),
  });
}

export async function confirm_stock_receiving(req, res) {
  const body = req.body ?? {};
  const id = body.id;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id) || !Number.isSafeInteger(body.revision) ||
      body.revision < 0 || typeof body.idempotency_key !== 'string' || !idempotency_pattern.test(body.idempotency_key) ||
      typeof body.received_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(body.received_at) ||
      !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100 ||
      (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > 1000))) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter a valid purchase, receipt date and one or more items.' } });
  }
  const entries = new Map();
  for (const row of body.items) {
    if (typeof row?.purchase_order_item_id !== 'string' || !mongoose.isValidObjectId(row.purchase_order_item_id)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Select valid purchase items.' } });
    }
    const key = row.purchase_order_item_id.toLowerCase();
    const item = {};
    let valid = !entries.has(key);
    for (const field of input_fields) {
      const value = row[field] ?? '';
      if (typeof value !== 'string' || value.length > 500) valid = false;
      else item[field] = value.trim();
    }
    if (!valid) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter valid values once per item.' } });
    entries.set(key, item);
  }
  const notes = body.notes?.trim();
  const request_hash = createHash('sha256').update(JSON.stringify([body.revision, body.received_at, notes ?? '', [...entries].sort()])).digest('hex');
  const counters = mongoose.connection.db.collection('counters');
  for (const _id of ['stock_receipt', 'inventory_batch']) {
    await counters.updateOne({ _id }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  }

  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const receipt_key = { purchase_order_id: id, idempotency_key: body.idempotency_key };
      const existing = await StockReceipt.findOne(receipt_key).session(session).select('unique_id received_by +request_hash').lean();
      if (existing) {
        if (String(existing.received_by) !== String(req.admin._id) || existing.request_hash !== request_hash) {
          return { status: 409, code: 'KEY_REUSED', message: 'This confirmation was already used. Reopen Receive Stock to make a new receipt.' };
        }
        return { status: 200, id: existing._id, unique_id: existing.unique_id };
      }
      const order = await PurchaseOrder.findById(id).session(session).lean();
      if (!order) return { status: 404, code: 'NOT_FOUND', message: 'Purchase order not found.' };
      if (![1, 2].includes(order.status) || order.revision !== body.revision) {
        return { status: 409, code: 'ORDER_CHANGED', message: 'This purchase changed or cannot receive stock. Reopen the purchase to continue.' };
      }
      const location = regional_fields(order);
      const city = await City.findOne({ _id: order.city_id, is_active: true, ...location }).session(session).select('storage_types timezone').lean();
      const warehouse = city && location.region_id && await Warehouse.findOne({ _id: order.warehouse_id, city_id: city._id, is_active: true, ...location }).session(session).select('name').lean();
      if (!warehouse) return { message: 'The destination must be an active warehouse in the purchase city.' };
      const received_at = business_time_to_utc(body.received_at, city.timezone);
      const received_day = body.received_at.slice(0, 10);
      if (!received_at || received_at > new Date() || received_day < order.purchase_date.toISOString().slice(0, 10)) {
        return { message: 'The received date must be on or after the purchase date and cannot be in the future.' };
      }
      const types = [];
      for (const type of city.storage_types) if (type.is_active) types.push(type._id);
      const zones = await StorageZone.find({ warehouse_id: warehouse._id, is_active: true, storage_type_id: { $in: types }, ...location })
        .select('name storage_type_id').session(session).lean();
      const eligible_zones = new Map(zones.map((zone) => [String(zone._id), zone]));
      const items = await receiving_items(order, session);
      const receipt_items = [];
      const used_zones = new Set();
      const product_units = new Map();
      const purchase_updates = {};
      let line_subtotal_through = 0;
      let line_cost_through = 0;
      let complete = true;
      let discrepancy = false;
      for (const [index, item] of items.entries()) {
        line_subtotal_through += item.line_total_cents;
        let next_line_cost = prorate(order.total_amount_cents, index + 1, items.length);
        if (order.subtotal_cents > 0) next_line_cost = prorate(order.total_amount_cents, line_subtotal_through, order.subtotal_cents);
        const line_cost = next_line_cost - line_cost_through;
        line_cost_through = next_line_cost;

        const before = item.received_purchase_quantity_base;
        const path = 'items.' + index + '.';
        if (!order.items[index]._id) purchase_updates[path + '_id'] = item._id;
        const key = String(item._id);
        const row = entries.get(key);
        if (!row) {
          if (before < item.ordered_quantity_base) complete = false;
          continue;
        }
        if (!item.can_receive) return { message: item.product_name + ' has no usable historical selling unit.' };
        for (const field of ['selling_unit_id', 'selling_unit_code', 'selling_unit_type', 'selling_conversion_factor']) {
          if (order.items[index][field] === undefined) purchase_updates[path + field] = item[field];
        }
        if (!quantity_pattern.test(row.received_purchase_quantity) ||
            (item.purchase_unit_type === 'COUNT' && row.received_purchase_quantity.includes('.'))) {
          return { message: 'Enter a valid purchase quantity for ' + item.product_name + '.' };
        }
        const quantity = parse_scaled_decimal(row.received_purchase_quantity, item.purchase_factor, 9);
        if (!quantity || quantity > item.ordered_quantity_base - before) {
          return { message: 'Purchase quantity exceeds the outstanding amount or is invalid for ' + item.product_name + '.' };
        }
        const after = before + quantity;
        if (after < item.ordered_quantity_base) complete = false;
        const received = {};
        for (const field of ['actual_quantity', 'accepted_quantity', 'hold_quantity', 'rejected_quantity']) {
          let value = row[field];
          if (field !== 'actual_quantity' && !value) value = '0';
          const amount = parse_scaled_decimal(value, item.selling_conversion_factor, 9);
          if (amount === null || (item.selling_unit_type === 'COUNT' && value.includes('.'))) {
            return { message: 'Enter valid actual and quality quantities for ' + item.product_name + '.' };
          }
          received[field] = amount;
        }
        const { actual_quantity: actual, accepted_quantity: accepted, hold_quantity: held, rejected_quantity: rejected } = received;
        if (BigInt(accepted) + BigInt(held) + BigInt(rejected) !== BigInt(actual)) {
          return { message: 'Accepted, held and rejected quantities must add up to the actual quantity for ' + item.product_name + '.' };
        }

        let expected;
        if (item.direct_weight) expected = quantity;
        else if (item.same_count) expected = parse_scaled_decimal(row.received_purchase_quantity, item.selling_conversion_factor, 9);
        else if (item.expected_inventory_qty_base !== undefined && item.expected_inventory_qty_base !== null) {
          expected = prorate(item.expected_inventory_qty_base, after, item.ordered_quantity_base)
            - prorate(item.expected_inventory_qty_base, before, item.ordered_quantity_base);
        }
        let variance;
        if (Number.isSafeInteger(expected)) variance = actual - expected;
        if ((variance || held || rejected || actual === 0) && !row.quality_notes) {
          return { message: 'Record quality notes for the variance, held, rejected or missing stock for ' + item.product_name + '.' };
        }
        if (variance || held || rejected || actual === 0) discrepancy = true;

        const accepted_zone = eligible_zones.get(row.accepted_storage_zone_id.toLowerCase());
        const hold_zone = eligible_zones.get(row.hold_storage_zone_id.toLowerCase());
        if ((accepted > 0 && !accepted_zone) || (held > 0 && !hold_zone)) {
          return { message: 'Select eligible warehouse zones for accepted and held stock for ' + item.product_name + '.' };
        }
        if (accepted) used_zones.add(accepted_zone._id);
        if (held) used_zones.add(hold_zone._id);
        let harvest_date;
        let expiry_date;
        let expires_at;
        if (row.harvest_date) {
          harvest_date = date_pattern.test(row.harvest_date) && business_time_to_utc(row.harvest_date, 'UTC');
          if (!harvest_date || row.harvest_date > received_day) return { message: 'Harvest must be on or before the receiving date for ' + item.product_name + '.' };
        }
        if (row.expiry_date) {
          expiry_date = date_pattern.test(row.expiry_date) && business_time_to_utc(row.expiry_date, 'UTC');
          if (!expiry_date || row.expiry_date < received_day) return { message: 'Expiry must be on or after the receiving date for ' + item.product_name + '.' };
          const next_day = new Date(expiry_date.getTime() + 86400000).toISOString().slice(0, 10);
          expires_at = business_time_to_utc(next_day, city.timezone);
          if (!expires_at) return { message: 'Enter a valid expiry date for ' + item.product_name + '.' };
        }

        const allocated = prorate(line_cost, after, item.ordered_quantity_base) - prorate(line_cost, before, item.ordered_quantity_base);
        let accepted_cost = 0;
        let through_hold_cost = 0;
        if (actual > 0) {
          accepted_cost = prorate(allocated, accepted, actual);
          through_hold_cost = prorate(allocated, accepted + held, actual);
        }
        const receipt_item = {
          _id: new mongoose.Types.ObjectId(), purchase_order_item_id: item._id, product_id: item.product_id, product_name: item.product_name, sku: item.sku,
          purchase_unit_id: item.purchase_unit_id, purchase_unit_code: item.purchase_unit_code, purchase_conversion_factor: item.purchase_factor,
          selling_unit_id: item.selling_unit_id, selling_unit_code: item.selling_unit_code, selling_conversion_factor: item.selling_conversion_factor,
          received_purchase_quantity_base: quantity, actual_received_quantity_base: actual, accepted_quantity_base: accepted, hold_quantity_base: held,
          rejected_quantity_base: rejected, expected_quantity_base: Number.isSafeInteger(expected) ? expected : undefined, quantity_variance_base: variance,
          expiry_date, expires_at, harvest_date, quality_notes: row.quality_notes, allocated_cost_cents: allocated,
          accepted_cost_cents: accepted_cost, hold_cost_cents: through_hold_cost - accepted_cost, rejected_cost_cents: allocated - through_hold_cost,
        };
        if (accepted) {
          receipt_item.accepted_storage_zone_id = accepted_zone._id;
          receipt_item.accepted_storage_zone_name = accepted_zone.name;
        }
        if (held) {
          receipt_item.hold_storage_zone_id = hold_zone._id;
          receipt_item.hold_storage_zone_name = hold_zone.name;
        }
        if (accepted || held) product_units.set(String(item.product_id), item.selling_unit_id);
        for (const field of ['received_purchase_quantity_base', 'actual_received_quantity_base', 'accepted_quantity_base', 'hold_quantity_base', 'rejected_quantity_base']) {
          const cumulative = (item[field] ?? 0) + receipt_item[field];
          if (!Number.isSafeInteger(cumulative)) return { message: 'The total received quantity is too large for ' + item.product_name + '.' };
          purchase_updates[path + field] = cumulative;
        }
        receipt_items.push(receipt_item);
      }
      if (receipt_items.length !== entries.size) return { message: 'Every item must belong to this purchase.' };
      for (const [product_id, unit_id] of product_units) {
        if (!await Product.findOne({ _id: product_id, selling_unit_id: unit_id }).session(session).select('_id').lean()) {
          return { message: 'A product selling unit has changed since this purchase. Review the product configuration before receiving stock.' };
        }
      }

      // Take write locks on the locations used by the receipt so concurrent configuration changes force revalidation.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      await Warehouse.updateOne({ _id: warehouse._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (used_zones.size) await StorageZone.updateMany({ _id: { $in: [...used_zones] } }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (product_units.size) await Product.updateMany({ _id: { $in: [...product_units.keys()] } }, { $inc: { __v: 1 } }, { session, timestamps: false });

      const status = complete ? 3 : 2;
      const updated = await PurchaseOrder.updateOne({ _id: order._id, status: order.status, revision: body.revision }, {
        $set: { ...purchase_updates, status, updated_by: req.admin._id }, $inc: { revision: 1, receipt_count: 1 },
      }, { session });
      if (!updated.matchedCount) throw new Error('Purchase changed during receipt confirmation');
      const receipt_number = await counters.findOneAndUpdate({ _id: 'stock_receipt' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
      if (!Number.isSafeInteger(receipt_number?.sequence) || receipt_number.sequence < 1) throw new Error('Invalid stock receipt sequence');
      const [receipt] = await StockReceipt.create([{
        ...receipt_key, ...location, unique_id: 'SR-' + receipt_number.sequence, request_hash, purchase_id: order.unique_id,
        city_id: order.city_id, city_name: order.city_name, supplier_id: order.supplier_id, supplier_name: order.supplier_snapshot.name,
        warehouse_id: order.warehouse_id, warehouse_name: order.warehouse_name, items: receipt_items, notes, received_at,
        received_by: req.admin._id, received_by_name: req.admin.name, confirmed_by: req.admin._id, confirmed_at: new Date(),
      }], { session });

      const batches = [];
      for (const item of receipt_items) {
        for (const [quality_status, quantity, total_cost_cents, storage_zone_id] of [
          [0, item.accepted_quantity_base, item.accepted_cost_cents, item.accepted_storage_zone_id],
          [1, item.hold_quantity_base, item.hold_cost_cents, item.hold_storage_zone_id],
        ]) {
          if (!quantity) continue;
          batches.push({
            ...location,
            _id: new mongoose.Types.ObjectId(), product_id: item.product_id, product_name: item.product_name, sku: item.sku,
            purchase_order_id: order._id, purchase_order_item_id: item.purchase_order_item_id, stock_receipt_id: receipt._id,
            stock_receipt_item_id: item._id, supplier_id: order.supplier_id, city_id: order.city_id, warehouse_id: order.warehouse_id,
            storage_zone_id, selling_unit_id: item.selling_unit_id, selling_unit_code: item.selling_unit_code,
            selling_conversion_factor: item.selling_conversion_factor, initial_quantity_base: quantity,
            quantity_on_hand_base: quantity, total_cost_cents, remaining_cost_cents: total_cost_cents, currency: order.currency, received_at,
            harvest_date: item.harvest_date, expiry_date: item.expiry_date, expires_at: item.expires_at, quality_status, created_by: req.admin._id,
          });
        }
      }
      const audit = { admin_id: req.admin._id, admin_name: req.admin.name, request_id: req.id, ...location };
      const logs = [
        { ...audit, action: 'stock_receipt_confirmed', target_type: 'stock_receipt', target_id: receipt._id, after: { unique_id: receipt.unique_id, purchase_order_id: order._id, items: receipt_items.length } },
        { ...audit, action: 'purchase_order_received_stock', target_type: 'purchase_order', target_id: order._id,
          before: { status: order.status }, after: { status, stock_receipt_id: receipt._id } },
      ];
      if (discrepancy) logs.push({ ...audit, action: 'stock_receipt_discrepancy_recorded', target_type: 'stock_receipt', target_id: receipt._id,
        after: { purchase_order_id: order._id, items: receipt_items.map((item) => ({
          purchase_order_item_id: item.purchase_order_item_id, quantity_variance_base: item.quantity_variance_base,
          hold_quantity_base: item.hold_quantity_base, rejected_quantity_base: item.rejected_quantity_base, quality_notes: item.quality_notes,
        })) } });
      if (batches.length) {
        const batch_number = await counters.findOneAndUpdate({ _id: 'inventory_batch' }, { $inc: { sequence: batches.length } }, { session, returnDocument: 'after' });
        if (!Number.isSafeInteger(batch_number?.sequence) || batch_number.sequence < batches.length) throw new Error('Invalid inventory batch sequence');
        const movements = [];
        for (const [index, batch] of batches.entries()) {
          const sequence = batch_number.sequence - batches.length + index + 1;
          batch.unique_id = 'BCH-' + sequence;
          movements.push({
            ...location,
            unique_id: 'MV-' + sequence, city_id: batch.city_id, warehouse_id: batch.warehouse_id, storage_zone_id: batch.storage_zone_id,
            product_id: batch.product_id, batch_id: batch._id, reference_id: receipt._id, quantity_base: batch.initial_quantity_base,
            quantity_before_base: 0, quantity_after_base: batch.initial_quantity_base, performed_by: req.admin._id,
            cost_change_cents: batch.total_cost_cents, currency: order.currency,
          });
          logs.push({ ...audit, action: 'inventory_batch_created', target_type: 'inventory_batch', target_id: batch._id,
            after: { unique_id: batch.unique_id, stock_receipt_id: receipt._id, quantity_on_hand_base: batch.initial_quantity_base, quality_status: batch.quality_status } });
        }
        await InventoryBatch.insertMany(batches, { session });
        await StockMovement.insertMany(movements, { session });
      }
      await ActivityLog.insertMany(logs, { session });
      return { status: 201, id: receipt._id, unique_id: receipt.unique_id };
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status ?? 400).json({ success: false, error: { code: result.code ?? 'VALIDATION_ERROR', message: result.message } });
  return res.status(result.status).json({ success: true, data: { id: result.id, unique_id: result.unique_id } });
}

export async function stock_receipt_list(req, res) {
  const input = req.query;
  const q = String(input.q ?? '').trim().slice(0, 100);
  let search_by = '';
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) search_by = input.search_by;
  const filters = { search_by, q, city_id: '', supplier_id: '', warehouse_id: '', status: '', from_date: '', to_date: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  for (const field of ['city_id', 'supplier_id', 'warehouse_id']) {
    if (typeof input[field] === 'string' && mongoose.isValidObjectId(input[field])) filter[field] = filters[field] = input[field];
  }
  if (input.status === '0') {
    filter.status = 0;
    filters.status = input.status;
  }
  if (q) {
    const pattern = new RegExp(RegExp.escape ? RegExp.escape(q) : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const fields = search_by ? [search_by] : Object.keys(search_fields);
    filter.$or = fields.map((field) => ({ [field]: pattern }));
  }
  const timezone = req.app.locals.timezone;
  for (const [name, operator] of [['from_date', '$gte'], ['to_date', '$lt']]) {
    if (typeof input[name] !== 'string' || !date_pattern.test(input[name])) continue;
    let date = business_time_to_utc(input[name], timezone);
    if (!date) continue;
    if (name === 'to_date') {
      const next_day = new Date(Date.parse(input[name]) + 86400000).toISOString().slice(0, 10);
      date = business_time_to_utc(next_day, timezone);
      if (!date) continue;
    }
    filters[name] = input[name];
    filter.received_at ??= {};
    filter.received_at[operator] = date;
  }
  const [receipts, total, cities, suppliers, warehouses] = await Promise.all([
    StockReceipt.find(filter).select('unique_id purchase_id supplier_name city_name warehouse_name items._id received_at received_by_name status')
      .sort({ received_at: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
    StockReceipt.countDocuments(filter), City.find().select('name_en country_id region_id').sort('name_en').lean(), Supplier.find().select('name').sort('name').lean(),
    Warehouse.find(filter.city_id ? { city_id: filter.city_id } : {}).select('name city_id country_id region_id').sort('name').lean(),
  ]);
  return res.render('stock_receipt/stock_receipt_list', {
    title: 'Stock Receipts', base_url: req.path, receipts, receipt_statuses, filters, search_fields, cities, suppliers, warehouses,
    total, page, pages: Math.max(1, Math.ceil(total / 20)), geography: await geography_options(),
  });
}

export async function stock_receipt_details(req, res) {
  const id = req.body?.id;
  const receipt = typeof id === 'string' && mongoose.isValidObjectId(id) && await StockReceipt.findById(id).lean();
  if (!receipt) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Stock receipt not found.' });
  const batches = await InventoryBatch.find({ stock_receipt_id: receipt._id }).select('unique_id stock_receipt_item_id quality_status').sort('_id').lean();
  return res.render('stock_receipt/stock_receipt_details', {
    title: 'Stock Receipt Details', active_url: '/stock_receipt_list', receipt, batches, receipt_statuses,
  });
}
