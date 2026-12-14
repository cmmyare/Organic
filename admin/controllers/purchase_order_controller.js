import mongoose from 'mongoose';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { City } from '../../shared/models/city.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { Product } from '../../shared/models/product.js';
import { Unit } from '../../shared/models/unit.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { purchase_statuses, charge_methods, charge_operations, valid_code } from '../../shared/constants/procurement.js';
import { calculate_line_total_cents } from '../../shared/services/pricing.js';
import { calculate_purchase_charges, parse_scaled_decimal } from '../../shared/services/procurement.js';
import { business_time_to_utc, utc_to_business_input } from '../../shared/utils/business_time.js';

const search_fields = { unique_id: 'Purchase ID', purchase_order_number: 'Order number', 'supplier_snapshot.name': 'Supplier name', 'items.sku': 'Item SKU' };

export async function list_purchase_order(req, res) {
  const history = req.path === '/supplier_purchase_history';
  let input = req.query;
  if (history) input = req.body ?? {};
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, input.search_by) ? input.search_by : '';
  const status = valid_code(input.status, purchase_statuses) ? String(input.status) : '';
  const filters = { q, search_by, status, city_id: '', supplier_id: '', warehouse_id: '', from_date: '', to_date: '' };
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  for (const field of ['city_id', 'supplier_id', 'warehouse_id']) {
    const value = input[field];
    if (typeof value !== 'string') continue;
    if (mongoose.isValidObjectId(value)) filter[field] = filters[field] = value;
  }
  const selected_supplier = history && filter.supplier_id ? await Supplier.findById(filter.supplier_id).select('name').lean() : null;
  if (history && !selected_supplier) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Supplier not found.' });
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.status = Number(status);
  const from = business_time_to_utc(String(input.from_date || '').slice(0, 10), 'UTC');
  const to = business_time_to_utc(String(input.to_date || '').slice(0, 10), 'UTC');
  if (from || to) filter.purchase_date = {};
  if (from) {
    filter.purchase_date.$gte = from;
    filters.from_date = from.toISOString().slice(0, 10);
  }
  if (to) {
    filter.purchase_date.$lte = to;
    filters.to_date = to.toISOString().slice(0, 10);
  }
  const [orders, total, cities, suppliers, warehouses] = await Promise.all([
    PurchaseOrder.find(filter).select('unique_id city_id city_name supplier_snapshot.name warehouse_id warehouse_name items.product_id purchase_date expected_delivery_date total_amount_cents status receipt_count created_by revision')
      .populate('created_by', 'name').sort({ purchase_date: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
    PurchaseOrder.countDocuments(filter),
    City.find().select('name_en is_active country_id region_id').sort({ name_en: 1 }).lean(),
    history ? [] : Supplier.find().select('name').sort({ name: 1 }).lean(),
    Warehouse.find(filter.city_id ? { city_id: filter.city_id } : {}).select('name city_id is_active country_id region_id').sort({ name: 1 }).lean(),
  ]);
  const active_cities = new Set(cities.filter((city) => city.is_active).map((city) => String(city._id)));
  const warehouse_cities = new Map(warehouses.filter((warehouse) => warehouse.is_active).map((warehouse) => [String(warehouse._id), String(warehouse.city_id)]));
  for (const order of orders) {
    order.can_receive = [1, 2].includes(order.status) && active_cities.has(String(order.city_id)) &&
      warehouse_cities.get(String(order.warehouse_id)) === String(order.city_id);
  }
  return res.render('purchase_order/purchase_order_list', {
    title: history ? `Purchase History — ${selected_supplier.name}` : 'Purchase Orders',
    active_url: history ? '/supplier_list' : '/purchase_order_list', base_url: req.path, history, orders, cities, suppliers, warehouses, filters,
    search_fields, purchase_statuses, page, total, pages: Math.max(1, Math.ceil(total / 20)), geography: await geography_options(),
  });
}

export async function purchase_order_form(req, res) {
  const editing = req.path === '/edit_purchase_order';
  let order = null;
  if (editing && typeof req.body?.id === 'string' && mongoose.isValidObjectId(req.body.id)) {
    order = await PurchaseOrder.findById(req.body.id).lean();
  }
  if (editing && !order) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Purchase order not found.' });
  if (order && order.status !== 0) return res.status(409).render('pages/error', { title: 'Purchase order', status: 409, message: 'Only a draft can be edited.' });
  const [cities, products, units, reference_names] = await Promise.all([
    City.find({ $or: [{ is_active: true }, { _id: { $in: order ? [order.city_id] : [] } }] }).select('name_en timezone is_active').sort({ name_en: 1 }).lean(),
    Product.find({ $or: [{ is_active: true }, { _id: { $in: order?.items.map((item) => item.product_id) || [] } }] }).select('name_en sku selling_unit_id is_active')
      .populate('selling_unit_id', 'code unit_type base_unit conversion_factor').sort({ name_en: 1 }).lean(),
    Unit.find({ $or: [{ is_active: true }, { _id: { $in: order?.items.map((item) => item.purchase_unit_id) || [] } }] }).select('code unit_type base_unit conversion_factor is_active').sort({ code: 1 }).lean(),
    order ? Promise.all([Supplier.findById(order.supplier_id).select('name').lean(), Warehouse.findById(order.warehouse_id).select('name').lean()]) : [],
  ]);
  const can_confirm = req.admin.type === 0 || res.locals.allowed_urls.has('/confirm_purchase_order');
  return res.render('purchase_order/purchase_order_form', {
    title: editing ? 'Edit Purchase Order' : 'Create Purchase Order', active_url: '/purchase_order_list', order, cities, products, units, reference_names, can_confirm, use_select2: true,
    today: utc_to_business_input(new Date(), req.app.locals.timezone).slice(0, 10),
  });
}

export async function purchase_order_details(req, res) {
  const id = req.body?.id;
  let order;
  if (typeof id === 'string' && mongoose.isValidObjectId(id)) {
    order = await PurchaseOrder.findById(id).populate('created_by confirmed_by cancelled_by', 'name').lean();
  }
  if (!order) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Purchase order not found.' });
  const confirming = req.path === '/confirm_purchase_order';
  if (confirming && order.status !== 0) return res.status(409).render('pages/error', { title: 'Purchase order', status: 409, message: 'Only a draft can be confirmed.' });
  const receiving = [1, 2].includes(order.status);
  const [activity, city, warehouse, receipts] = await Promise.all([
    ActivityLog.find({ target_type: 'purchase_order', target_id: order._id }).select('action admin_name created_at').sort({ created_at: -1 }).limit(50).lean(),
    confirming || receiving ? City.findById(order.city_id).select('is_active procurement_revision').lean() : null,
    receiving ? Warehouse.exists({ _id: order.warehouse_id, city_id: order.city_id, is_active: true }) : null,
    order.receipt_count > 0 ? StockReceipt.find({ purchase_order_id: order._id }).select('unique_id received_at').sort({ received_at: -1 }).lean() : [],
  ]);
  return res.render('purchase_order/purchase_order_details', {
    title: confirming ? 'Confirm Purchase' : 'Purchase Order Details', active_url: '/purchase_order_list', order, activity, confirming,
    review_required: confirming && (!city?.is_active || city.procurement_revision !== order.procurement_revision),
    purchase_statuses, charge_methods, charge_operations, can_receive: Boolean(warehouse && city?.is_active), receipts,
  });
}

export async function city_procurement_settings(req, res) {
  const grant = req.query.mode === 'edit' ? '/edit_purchase_order' : '/add_purchase_order';
  if (req.admin.type !== 0 && !res.locals.allowed_urls.has(grant)) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Purchase editing access is required.' } });
  }
  const id = String(req.query.city_id || '');
  const city = mongoose.isValidObjectId(id) ? await City.findOne({ _id: id, is_active: true })
    .select('name_en timezone currency procurement_revision procurement_settings').lean() : null;
  if (!city) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Select an active city.' } });
  const [warehouses, suppliers] = await Promise.all([
    Warehouse.find({ city_id: id, is_active: true }).select('name').sort({ name: 1 }).lean(),
    Supplier.find({ city_ids: id, is_active: true }).select('name').sort({ name: 1 }).lean(),
  ]);
  const can_override = req.admin.type === 0 || res.locals.allowed_urls.has('/override_purchase_charges');
  const charges = city.procurement_settings.filter((charge) => charge.is_active).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  return res.json({ success: true, data: { name: city.name_en, currency: city.currency,
    today: utc_to_business_input(new Date(), city.timezone).slice(0, 10), revision: city.procurement_revision, charges,
    warehouses, suppliers, can_override,
  } });
}

export async function save_purchase_order(req, res) {
  const body = req.body || {};
  const confirming_saved = req.path === '/confirm_purchase_order';
  if (confirming_saved && req.is('application/x-www-form-urlencoded')) return purchase_order_details(req, res);
  const creating = req.path === '/save_purchase_order';
  const confirming = confirming_saved || body.intent === 'confirm';
  const can_override = req.admin.type === 0 || res.locals.allowed_urls.has('/override_purchase_charges');
  if (confirming && req.admin.type !== 0 && !res.locals.allowed_urls.has('/confirm_purchase_order')) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Purchase confirmation access is required.' } });
  }
  if ((!creating && !mongoose.isValidObjectId(String(body.id || ''))) ||
      (!confirming_saved && !['draft', 'confirm'].includes(body.intent))) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid purchase order and action.' } });
  }
  const order_id = creating ? new mongoose.Types.ObjectId() : String(body.id);
  const counters = mongoose.connection.db.collection('counters');
  if (creating && !await counters.findOne({ _id: 'purchase_order' })) {
    let sequence = 0;
    for await (const order of PurchaseOrder.find({ unique_id: /^PU-[1-9][0-9]*$/ }).select('unique_id').lean().cursor()) {
      sequence = Math.max(sequence, Number(order.unique_id.slice(3)));
    }
    await counters.updateOne({ _id: 'purchase_order' }, { $setOnInsert: { sequence } }, { upsert: true });
  }
  const session = await mongoose.startSession();
  let failure;
  try {
    failure = await session.withTransaction(async () => {
      const before = creating ? null : await PurchaseOrder.findById(order_id).session(session).lean();
      if (!creating && (!before || before.status !== 0 || before.revision !== body.revision)) {
        return { status: 409, code: 'ORDER_CHANGED', message: 'This draft changed. Reload it before continuing.' };
      }
      const input = confirming_saved ? {
        city_id: String(before.city_id), supplier_id: String(before.supplier_id), warehouse_id: String(before.warehouse_id),
        purchase_date: before.purchase_date.toISOString().slice(0, 10), expected_delivery_date: before.expected_delivery_date?.toISOString().slice(0, 10),
        notes: before.notes, items: before.items.map((item) => ({
          product_id: String(item.product_id), purchase_unit_id: String(item.purchase_unit_id),
          quantity: item.ordered_quantity, unit_cost_cents: item.unit_cost_cents,
          expected_qty_per_purchase_unit_base: item.expected_qty_per_purchase_unit_base,
        })),
        charges: before.charges.filter((charge) => charge.entered_value !== undefined).map((charge) => ({ charge_id: String(charge.charge_id), value: charge.entered_value })),
        procurement_revision: before.procurement_revision,
      } : body;
      const { city_id, supplier_id, warehouse_id } = input;
      if ([city_id, supplier_id, warehouse_id].some((value) => typeof value !== 'string' || !mongoose.isValidObjectId(value))) {
        return { message: 'Select a valid city, supplier and warehouse.' };
      }
      const purchase_date = /^\d{4}-\d{2}-\d{2}$/.test(input.purchase_date) ? business_time_to_utc(input.purchase_date, 'UTC') : null;
      const expected_delivery_date = /^\d{4}-\d{2}-\d{2}$/.test(input.expected_delivery_date) ? business_time_to_utc(input.expected_delivery_date, 'UTC') : null;
      if (!purchase_date || (input.expected_delivery_date && (!expected_delivery_date || expected_delivery_date < purchase_date))) {
        return { message: 'Enter a valid purchase date and an expected delivery date on or after it.' };
      }
      if (!Array.isArray(input.items) || !input.items.length || input.items.length > 100 ||
          !Array.isArray(input.charges) || input.charges.length > 40) {
        return { message: 'Provide 1–100 purchase items and up to 40 charge inputs.' };
      }
      const city = await City.findById(city_id).select('name_en currency is_active procurement_revision procurement_settings country_id region_id').session(session).lean();
      if (!city?.is_active) return { message: 'Select an active city.' };
      if (city.procurement_revision !== input.procurement_revision) {
        return { status: 409, code: 'CONFIGURATION_CHANGED', message: 'City charges changed. Reload the settings and review the purchase.' };
      }
      if (!confirming_saved && before && String(before.city_id) === city_id && before.procurement_revision !== city.procurement_revision &&
          input.review_configuration !== city.procurement_revision) {
        return { status: 409, code: 'CONFIGURATION_CHANGED', message: 'Review the updated charges before saving this draft.' };
      }
      if (!city.region_id) return { message: 'Map this city to a country and region before saving purchases.' };
      const warehouse = await Warehouse.findOne({ _id: warehouse_id, city_id, is_active: true, ...regional_fields(city) }).select('name').session(session).lean();
      const supplier = await Supplier.findOne({ _id: supplier_id, city_ids: city_id, is_active: true })
        .select('name contact_name phone email location').session(session).lean();
      if (!warehouse || !supplier) return { message: 'Select an active warehouse and supplier that serve this city.' };
      if (input.items.some((item) => !item || [item.product_id, item.purchase_unit_id].some((value) =>
        typeof value !== 'string' || !mongoose.isValidObjectId(value)))) return { message: 'Select valid products and purchase units.' };

      const product_rows = await Product.find({ _id: { $in: input.items.map((item) => item.product_id) }, is_active: true })
        .select('name_en sku selling_unit_id').populate('selling_unit_id', 'code unit_type base_unit conversion_factor').session(session).lean();
      const unit_rows = await Unit.find({ _id: { $in: input.items.map((item) => item.purchase_unit_id) }, is_active: true })
        .select('code unit_type base_unit conversion_factor').session(session).lean();
      const products = new Map(product_rows.map((row) => [String(row._id), row]));
      const units = new Map(unit_rows.map((row) => [String(row._id), row]));
      const items = [];
      const seen = new Set();
      let subtotal_cents = 0;
      for (const [index, row] of input.items.entries()) {
        const product = products.get(row.product_id.toLowerCase());
        const unit = units.get(row.purchase_unit_id.toLowerCase());
        if (!product || !unit) return { message: `Item ${index + 1} requires an active product and purchase unit.` };
        const selling_unit = product.selling_unit_id;
        if (!selling_unit) return { message: `Item ${index + 1} needs a configured selling unit.` };
        const key = `${product._id}/${unit._id}`;
        if (seen.has(key)) return { message: `Item ${index + 1} repeats a product and purchase-unit combination.` };
        seen.add(key);
        const ordered_quantity = typeof row.quantity === 'string' || typeof row.quantity === 'number' ? String(row.quantity).trim() : '';
        const weighted = unit.unit_type === 'WEIGHT';
        let purchase_factor = unit.conversion_factor;
        if (confirming_saved && !weighted && !before.items[index].selling_unit_id) purchase_factor = 1;
        const ordered_quantity_base = parse_scaled_decimal(ordered_quantity, purchase_factor, 9);
        const unit_cost_cents = confirming_saved ? row.unit_cost_cents : parse_scaled_decimal(row.unit_cost, 100);
        if (!ordered_quantity_base || (!weighted && !/^\d+$/.test(ordered_quantity)) || !Number.isSafeInteger(unit_cost_cents) || unit_cost_cents < 0) {
          return { message: `Check item ${index + 1}. Count quantities must be whole. Weight must convert to whole grams. Enter a valid cost.` };
        }
        const selling_weight = selling_unit.unit_type === 'WEIGHT';
        const same_unit = selling_unit._id.equals(unit._id);
        const compatible_weight = weighted && selling_weight && unit.base_unit === selling_unit.base_unit;
        let expected_qty_per_purchase_unit_base;
        let expected_inventory_qty_base;
        let estimate_numerator;
        if (compatible_weight) {
          expected_inventory_qty_base = ordered_quantity_base;
        } else if (same_unit) {
          estimate_numerator = BigInt(ordered_quantity_base) * BigInt(selling_unit.conversion_factor);
        } else {
          if (confirming_saved) {
            expected_qty_per_purchase_unit_base = row.expected_qty_per_purchase_unit_base ?? undefined;
          } else {
            let entered = row.expected_qty_per_purchase_unit;
            if (typeof entered === 'string') entered = entered.trim();
            if (entered !== undefined && entered !== null && entered !== '') {
              expected_qty_per_purchase_unit_base = parse_scaled_decimal(entered, selling_unit.conversion_factor, 9);
              if (!expected_qty_per_purchase_unit_base || (!selling_weight && !/^\d+$/.test(entered))) {
                return { message: `Item ${index + 1} needs a positive expected quantity in valid selling-unit increments.` };
              }
            }
          }
          if (expected_qty_per_purchase_unit_base !== undefined) {
            estimate_numerator = BigInt(ordered_quantity_base) * BigInt(expected_qty_per_purchase_unit_base);
          }
        }
        if (estimate_numerator !== undefined) {
          const divisor = BigInt(purchase_factor);
          const estimate = estimate_numerator / divisor;
          if (estimate_numerator % divisor !== 0n || estimate > BigInt(Number.MAX_SAFE_INTEGER)) {
            return { message: `Item ${index + 1} expected inventory must fit in whole base units.` };
          }
          expected_inventory_qty_base = Number(estimate);
        }

        let line_total_cents;
        try {
          line_total_cents = calculate_line_total_cents(ordered_quantity_base, unit_cost_cents, purchase_factor);
          subtotal_cents += line_total_cents;
          if (!Number.isSafeInteger(subtotal_cents)) throw new RangeError('Subtotal exceeds safe cents');
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          return { message: 'The item subtotal is too large.' };
        }
        if (confirming_saved) {
          const saved = before.items[index];
          if (saved.purchase_conversion_factor !== unit.conversion_factor || saved.purchase_unit_type !== unit.unit_type ||
              saved.purchase_unit_code !== unit.code || saved.ordered_quantity_base !== ordered_quantity_base) {
            return { status: 409, code: 'ITEM_CHANGED', message: 'A purchase unit changed. Review and save the draft again.' };
          }
          if (saved.selling_unit_id && (!selling_unit._id.equals(saved.selling_unit_id) ||
              saved.selling_unit_code !== selling_unit.code || saved.selling_conversion_factor !== selling_unit.conversion_factor ||
              saved.expected_inventory_qty_base !== expected_inventory_qty_base)) {
            return { status: 409, code: 'ITEM_CHANGED', message: 'A selling unit or expected quantity changed. Review and save the draft again.' };
          }
        }
        items.push({
          product_id: product._id, product_name: product.name_en, sku: product.sku,
          selling_unit_id: selling_unit._id, selling_unit_code: selling_unit.code, selling_unit_type: selling_unit.unit_type,
          selling_conversion_factor: selling_unit.conversion_factor,
          purchase_unit_id: unit._id, purchase_unit_code: unit.code, purchase_unit_type: unit.unit_type,
          purchase_conversion_factor: unit.conversion_factor, ordered_quantity, ordered_quantity_base,
          expected_qty_per_purchase_unit_base, expected_inventory_qty_base, unit_cost_cents, line_total_cents,
        });
      }
      const configs = city.procurement_settings.filter((row) => row.is_active).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
      const preserved_overrides = new Map();
      const charge_inputs = input.charges.slice();
      if (!can_override && !confirming_saved && before && String(before.city_id) === city_id && before.procurement_revision === city.procurement_revision) {
        const submitted_ids = new Set(charge_inputs.map((entry) => entry?.charge_id));
        for (const charge of before.charges) {
          if (charge.calculation_type === 0 || charge.entered_value === undefined) continue;
          const id = String(charge.charge_id);
          preserved_overrides.set(id, charge.entered_value);
          if (!submitted_ids.has(id)) charge_inputs.push({ charge_id: id, value: charge.entered_value });
        }
      }
      const totals = calculate_purchase_charges(configs, charge_inputs, subtotal_cents, can_override || confirming_saved, preserved_overrides);
      if (totals.message) return totals.configuration_changed ? { ...totals, status: 409, code: 'CONFIGURATION_CHANGED' } : totals;
      if (confirming_saved && before.total_amount_cents !== totals.total_amount_cents) {
        return { status: 409, code: 'ORDER_CHANGED', message: 'The purchase total changed. Review and save the draft again.' };
      }

      // Write to the configuration document so a concurrent city edit conflicts with this transaction.
      await City.updateOne({ _id: city._id }, { $inc: { purchase_write_version: 1 } }, { session, timestamps: false });
      await Warehouse.updateOne({ _id: warehouse._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      const values = {
        ...regional_fields(city),
        city_id, supplier_id, warehouse_id, city_name: city.name_en, warehouse_name: warehouse.name,
        supplier_snapshot: { name: supplier.name, contact_name: supplier.contact_name, phone: supplier.phone, email: supplier.email, location: supplier.location },
        purchase_date, expected_delivery_date, items, ...totals, subtotal_cents, currency: city.currency,
        procurement_revision: city.procurement_revision, status: confirming ? 1 : 0, notes: String(input.notes || '').trim().slice(0, 1000),
        updated_by: req.admin._id,
        ...(confirming ? { confirmed_at: new Date(), confirmed_by: req.admin._id } : {}),
      };
      if (confirming_saved) {
        values.items = before.items;
        values.charges = before.charges;
        values.city_name = before.city_name;
        values.warehouse_name = before.warehouse_name;
        values.supplier_snapshot = before.supplier_snapshot;
      }
      if (creating) {
        const counter = await counters.findOneAndUpdate({ _id: 'purchase_order' }, { $inc: { sequence: 1 } }, { returnDocument: 'after', session });
        if (!Number.isSafeInteger(counter?.sequence) || counter.sequence < 1) throw new Error('Invalid purchase order sequence');
        const unique_id = 'PU-' + counter.sequence;
        await PurchaseOrder.create([{ _id: order_id, unique_id, purchase_order_number: unique_id,
          ...values, created_by: req.admin._id }], { session });
      } else {
        const result = await PurchaseOrder.updateOne({ _id: order_id, status: 0, revision: body.revision },
          { $set: values, $inc: { revision: 1 } }, { session, runValidators: true });
        if (!result.matchedCount) throw new Error('Draft changed inside transaction');
      }
      const actions = [creating ? 'purchase_order_created' : 'purchase_order_updated'];
      if (confirming) actions.push('purchase_order_confirmed');
      await ActivityLog.insertMany(actions.map((action) => ({
        admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'purchase_order', target_id: order_id,
        before, after: values, request_id: req.id,
        ...regional_fields(before?.region_id && String(before.region_id) !== String(city.region_id) ? null : city),
      })), { session });
      return null;
    });
  } finally {
    await session.endSession();
  }
  if (failure) {
    return res.status(failure.status || 400).json({ success: false, error: { code: failure.code || 'VALIDATION_ERROR', message: failure.message } });
  }
  return res.status(creating ? 201 : 200).json({ success: true, data: { id: order_id } });
}

export async function cancel_purchase_order(req, res) {
  const id = String(req.body?.id || '');
  const reason = String(req.body?.reason || '').trim();
  const revision = req.body?.revision;
  if (!mongoose.isValidObjectId(id) || !Number.isSafeInteger(revision) || reason.length < 3 || reason.length > 500) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter a cancellation reason of 3–500 characters.' } });
  }
  const session = await mongoose.startSession();
  let cancelled;
  try {
    cancelled = await session.withTransaction(async () => {
      const values = { status: 4, cancellation_reason: reason, cancelled_at: new Date(), cancelled_by: req.admin._id, updated_by: req.admin._id };
      const before = await PurchaseOrder.findOneAndUpdate({ _id: id, revision, status: { $in: [0, 1] }, receipt_count: 0 },
        { $set: values, $inc: { revision: 1 } }, { session }).select('status receipt_count country_id region_id').lean();
      if (!before) return false;
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'purchase_order_cancelled', target_type: 'purchase_order',
        target_id: id, before, after: values, request_id: req.id, ...regional_fields(before),
      }], { session });
      return true;
    });
  } finally {
    await session.endSession();
  }
  if (!cancelled) return res.status(409).json({ success: false, error: { code: 'ORDER_CHANGED', message: 'The order changed or cannot be cancelled.' } });
  return res.json({ success: true, data: { id } });
}

