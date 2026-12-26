import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { CustomerOrder, customer_order_statuses } from '../../shared/models/customer_order.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { add_address_routes } from '../../shared/services/delivery.js';
import { max_order_items, quote_customer_order, release_order_stock, reserve_order_stock } from '../../shared/services/customer_order.js';
import { inventory_balances, select_fefo_batches } from '../../shared/services/inventory.js';
import { get_current_prices } from '../../shared/services/pricing.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { unique_id: 'Order ID', name: 'Customer name', phone: 'Phone', customer_id: 'Customer ID' };
const classifications = { PERSONAL: 'Personal', BUSINESS: 'Business' };
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;
const key_pattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const lookup_size = 20;

export async function list_customer_order(req, res) {
  let input = req.query;
  if (req.method === 'POST') input = req.body ?? {};
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', from_date: '', to_date: '', country_id: '', region_id: '',
    city_id: '', warehouse_id: '', customer_type_id: '', account_classification: '', status: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  for (const [field, path] of [['city_id', 'city_id'], ['warehouse_id', 'warehouse_id'], ['customer_type_id', 'customer_snapshot.customer_type_id']]) {
    if (typeof input[field] !== 'string' || !mongoose.isObjectIdOrHexString(input[field])) continue;
    filters[field] = input[field];
    filter[path] = input[field];
  }
  if (typeof input.account_classification === 'string' && Object.hasOwn(classifications, input.account_classification)) {
    filters.account_classification = input.account_classification;
    filter['customer_snapshot.account_classification'] = input.account_classification;
  }
  if (['0', '1', '2'].includes(input.status)) {
    filters.status = input.status;
    filter.status = Number(input.status);
  }
  for (const [name, operator] of [['from_date', '$gte'], ['to_date', '$lt']]) {
    if (typeof input[name] !== 'string' || !date_pattern.test(input[name])) continue;
    const date = business_time_to_utc(input[name], req.app.locals.timezone);
    if (!date) continue;
    if (name === 'to_date') date.setTime(date.getTime() + 86_400_000);
    filters[name] = input[name];
    filter.created_at ??= {};
    filter.created_at[operator] = date;
  }
  if (filters.q) {
    const text = filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(text, 'i');
    const digits = filters.q.replace(/\D/g, '').replace(/^0+/, '');
    filter.$or = [];
    if (['', 'unique_id'].includes(filters.search_by)) filter.$or.push({ unique_id: pattern });
    if (['', 'name'].includes(filters.search_by)) filter.$or.push({ 'customer_snapshot.name': pattern }, { 'customer_snapshot.business_name': pattern });
    if (['', 'phone'].includes(filters.search_by) && digits.length >= 3) filter.$or.push({ 'customer_snapshot.normalized_phone': new RegExp(digits) });
    if (['', 'customer_id'].includes(filters.search_by)) filter.$or.push({ 'customer_snapshot.unique_id': new RegExp(`^${text}$`, 'i') });
    if (!filter.$or.length) filter.$or.push({ _id: { $exists: false } });
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  const [orders, total, cities, warehouses, geography] = await Promise.all([
    CustomerOrder.find(filter).select('unique_id revision status city_name warehouse_name customer_snapshot items.product_id items.allocations currency total_amount_cents created_at')
      .sort({ created_at: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
    CustomerOrder.countDocuments(filter),
    City.find().select('name_en country_id region_id customer_types').sort('name_en').lean(),
    Warehouse.find().select('name city_id country_id region_id').sort('name').lean(),
    geography_options(),
  ]);
  const batch_ids = [];
  for (const order of orders) {
    if (order.status !== 1) continue;
    for (const item of order.items) for (const row of item.allocations) batch_ids.push(row.batch_id);
  }
  const unsafe_batches = new Set();
  if (batch_ids.length) {
    const batches = await InventoryBatch.aggregate([{ $match: { _id: { $in: batch_ids } } }, ...inventory_balances(new Date()), { $project: { is_sellable: 1 } }]);
    for (const batch of batches) if (!batch.is_sellable) unsafe_batches.add(String(batch._id));
  }
  for (const order of orders) {
    order.needs_attention = order.status === 1 && order.items.some((item) => item.allocations.some((row) => unsafe_batches.has(String(row.batch_id))));
  }
  const type_options = [];
  for (const city of cities) {
    for (const type of city.customer_types ?? []) type_options.push([type._id, `${type.name} · ${city.name_en}`, city._id, city.country_id, city.region_id]);
  }
  return res.render('customer_order/customer_order_list', { title: 'Customer Orders', orders, total, page, pages: Math.max(1, Math.ceil(total / 20)),
    filters, search_fields, classifications, customer_order_statuses, cities, warehouses, type_options, geography, idempotency_key: randomUUID() });
}

export async function customer_order_form(req, res) {
  const editing = req.path === '/edit_customer_order';
  const id = req.body?.id;
  let order = null;
  if (editing) {
    if (mongoose.isObjectIdOrHexString(id)) order = await CustomerOrder.findById(id).lean();
    if (!order) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer order not found.' });
    if (order.status !== 0) return res.status(409).render('pages/error', { title: 'Customer order', status: 409, message: 'Only a draft can be edited.' });
  }
  let title = 'Add Customer Order';
  if (order) title = `Edit Customer Order — ${order.unique_id}`;
  return res.render('customer_order/customer_order_form', { title, active_url: '/customer_order_list', order, max_order_items, idempotency_key: randomUUID(), use_select2: true });
}

export async function customer_order_details(req, res) {
  const confirming = req.path === '/confirm_customer_order';
  const id = req.body?.id;
  let order = null;
  if (mongoose.isObjectIdOrHexString(id)) order = await CustomerOrder.findById(id).populate('created_by confirmed_by cancelled_by', 'name')
    .populate('items.allocations.storage_zone_id', 'name').lean();
  if (!order) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer order not found.' });
  if (confirming && order.status !== 0) {
    return res.status(409).render('pages/error', { title: 'Customer order', status: 409, message: 'Only a draft can be confirmed.' });
  }
  let quote_hash = null;
  let problems = [];
  if (confirming) {
    const quote = await quote_customer_order({ ...order, items: order.items.map((item) => ({ product_id: item.product_id, quantity_base: item.quantity_base })) });
    if (quote.fields) problems = Object.values(quote.fields);
    else {
      Object.assign(order, quote.values);
      quote_hash = quote.quote_hash;
      problems = quote.issues.map((issue) => issue.message);
    }
  }
  const batch_states = new Map();
  if (order.status === 1) {
    const batch_ids = [];
    for (const item of order.items) for (const row of item.allocations) batch_ids.push(row.batch_id);
    const batches = await InventoryBatch.aggregate([{ $match: { _id: { $in: batch_ids } } }, ...inventory_balances(new Date()),
      { $project: { is_sellable: 1, expiry_state: 1, quality_status: 1 } }]);
    for (const batch of batches) {
      if (batch.is_sellable) continue;
      let state = 'Product or location unavailable';
      if (batch.quality_status === 1) state = 'On hold';
      if (batch.expiry_state === 2) state = 'Expired';
      batch_states.set(String(batch._id), state);
    }
  }
  const activity = await ActivityLog.find({ target_type: 'customer_order', target_id: order._id }).select('action admin_name created_at').sort({ created_at: -1, _id: -1 }).limit(50).lean();
  let title = `Customer Order — ${order.unique_id}`;
  if (confirming) title = `Confirm Customer Order — ${order.unique_id}`;
  return res.render('customer_order/customer_order_details', { title, active_url: '/customer_order_list', order, activity, confirming, problems, quote_hash,
    quote_changed: req.body.quote_changed === '1',
    batch_states, customer_order_statuses, classifications, idempotency_key: randomUUID() });
}

export async function search_order_customer(req, res) {
  const q = String(req.body?.q ?? '').trim().slice(0, 100);
  const page = Math.min(1000, Math.max(1, Number.parseInt(req.body?.page, 10) || 1));
  const filter = { is_active: true, city_id: { $in: await City.distinct('_id', { is_active: true }) } };
  if (q) {
    const text = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(text, 'i');
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const words = [];
    for (const word of text.split(/\s+/)) words.push({ $or: [{ first_name: new RegExp(word, 'i') }, { last_name: new RegExp(word, 'i') }] });
    filter.$or = [{ unique_id: pattern }, { 'business_details.business_name': pattern }, { $and: words }];
    if (digits.length >= 3) filter.$or.push({ normalized_phone: new RegExp(digits) });
  }
  const customers = await Customer.find(filter).select('unique_id first_name last_name phone business_details.business_name')
    .sort({ first_name: 1, last_name: 1, _id: 1 }).skip((page - 1) * lookup_size).limit(lookup_size + 1).lean();
  const results = [];
  for (const row of customers.slice(0, lookup_size)) {
    const parts = [row.unique_id, `${row.first_name} ${row.last_name}`];
    if (row.business_details) parts.push(row.business_details.business_name);
    parts.push(row.phone);
    results.push({ id: row._id, text: parts.join(' · ') });
  }
  return res.json({ success: true, data: { results, more: customers.length > lookup_size } });
}

export async function order_customer_options(req, res) {
  const id = req.body?.customer_id;
  let customer = null;
  if (mongoose.isObjectIdOrHexString(id)) {
    customer = await Customer.findOne({ _id: id, is_active: true }).select('city_id account_classification country_id region_id').populate('country_id region_id', 'name_en')
      .populate('city_id', 'name_en currency is_active').lean();
  }
  if (!customer?.city_id?.is_active) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Choose an active customer in an active city.' } });
  const [addresses, warehouses] = await Promise.all([
    CustomerAddress.find({ customer_id: customer._id, is_active: true }).select('unique_id address_name address is_default district_id')
      .populate('district_id', 'name').sort({ is_default: -1, created_at: 1, _id: 1 }).lean(),
    Warehouse.find({ city_id: customer.city_id._id, is_active: true, district_id: { $ne: null } }).select('name').sort('name').lean(),
  ]);
  await add_address_routes(customer.city_id._id, addresses);
  const address_rows = [];
  for (const row of addresses) {
    address_rows.push({ _id: row._id, unique_id: row.unique_id, address_name: row.address_name, address: row.address, is_default: row.is_default,
      district: row.district_id?.name ?? null, is_deliverable: row.routes.length > 0 });
  }
  return res.json({ success: true, data: { country: customer.country_id?.name_en, region: customer.region_id?.name_en, city: customer.city_id.name_en,
    currency: customer.city_id.currency, classification: classifications[customer.account_classification], addresses: address_rows, warehouses } });
}

export async function search_order_product(req, res) {
  const { customer_id, warehouse_id } = req.body ?? {};
  let customer = null;
  let warehouse = null;
  if (mongoose.isObjectIdOrHexString(customer_id)) customer = await Customer.findOne({ _id: customer_id, is_active: true }).select('city_id account_classification').lean();
  if (customer && mongoose.isObjectIdOrHexString(warehouse_id)) warehouse = await Warehouse.findOne({ _id: warehouse_id, city_id: customer.city_id, is_active: true }).select('_id').lean();
  if (!warehouse) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a customer and warehouse first.' } });
  const q = String(req.body.q ?? '').trim().slice(0, 100);
  const page = Math.min(1000, Math.max(1, Number.parseInt(req.body.page, 10) || 1));
  const now = new Date();
  const city = await City.findById(customer.city_id).select('currency').lean();
  const priced = await ProductPrice.distinct('product_id', { city_id: city._id, price_type: 'RETAIL', currency: city.currency, effective_from: { $lte: now },
    $or: [{ effective_to: null }, { effective_to: { $gt: now } }] });
  const filter = { _id: { $in: priced }, is_active: true, allow_one_time_order: { $ne: false } };
  if (customer.account_classification === 'BUSINESS') filter.allow_business_order = { $ne: false };
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name_en: pattern }, { name_so: pattern }, { sku: pattern }];
  }
  const products = await Product.find(filter).select('name_en sku selling_unit_id minimum_qty_base increment_qty_base').populate('selling_unit_id', 'code conversion_factor')
    .sort({ name_en: 1, _id: 1 }).skip((page - 1) * lookup_size).limit(lookup_size + 1).lean();
  const shown = products.slice(0, lookup_size);
  const ids = shown.map((product) => product._id);
  const [prices, batches] = await Promise.all([get_current_prices(ids, now, city._id), select_fefo_batches({ product_id: ids, city_id: city._id, warehouse_id, now })]);
  const results = [];
  for (const product of shown) {
    let available_base = 0;
    for (const batch of batches) if (batch.product_id.equals(product._id)) available_base += batch.available;
    const { code, conversion_factor } = product.selling_unit_id;
    results.push({ id: product._id, text: `${product.name_en} · ${product.sku}`, unit_code: code, minimum: product.minimum_qty_base / conversion_factor,
      step: product.increment_qty_base / conversion_factor, available: available_base / conversion_factor, unit_price_cents: prices[String(product._id)].RETAIL.amount_cents });
  }
  return res.json({ success: true, data: { results, more: products.length > lookup_size } });
}

export async function customer_order_quote(req, res) {
  const { customer_id, customer_address_id, warehouse_id, items } = req.body ?? {};
  if (!Array.isArray(items)) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the order items.' } });
  const quote = await quote_customer_order({ customer_id, customer_address_id, warehouse_id, items: items.map((item) => ({ product_id: item?.product_id, quantity: item?.quantity })) });
  if (quote.fields) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: Object.values(quote.fields)[0], fields: quote.fields } });
  }
  const { values, issues, available, products } = quote;
  const rows = [];
  for (const [index, item] of values.items.entries()) {
    const product = products.get(String(item.product_id));
    const row = { product_id: item.product_id, unit_code: item.selling_unit_code, unit_price_cents: item.unit_price_cents, line_total_cents: item.line_total_cents, available: null,
      minimum: product.minimum_qty_base / item.selling_conversion_factor, step: product.increment_qty_base / item.selling_conversion_factor };
    if (values.warehouse_id) row.available = available[index] / item.selling_conversion_factor;
    rows.push(row);
  }
  return res.json({ success: true, data: { items: rows, issues, route: values.route_snapshot, currency: values.currency, subtotal_cents: values.subtotal_cents,
    delivery_fee_cents: values.delivery_fee_cents, total_amount_cents: values.total_amount_cents, quote_hash: quote.quote_hash } });
}

export async function save_customer_order_draft(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_customer_order_draft';
  const { customer_id, customer_address_id, warehouse_id, idempotency_key } = body;
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Customer order not found.' } });
  if (!Array.isArray(body.items) || typeof body.notes !== 'string' || body.notes.trim().length > 1000 || (editing && !Number.isSafeInteger(body.revision)) ||
      (!editing && !(typeof idempotency_key === 'string' && key_pattern.test(idempotency_key)))) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the order, or reopen the page to continue.' } });
  }
  const notes = body.notes.trim();
  const items = body.items.map((item) => ({ product_id: item?.product_id, quantity: item?.quantity }));
  const draft_hash = createHash('sha256').update(JSON.stringify([customer_id, customer_address_id, warehouse_id, items, notes])).digest('hex');
  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: 'customer_order' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      if (editing) {
        before = await CustomerOrder.findById(body.id).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Customer order not found.' };
        if (before.status !== 0 || before.revision !== body.revision) {
          return { status: 409, code: 'ORDER_CHANGED', message: 'This order changed. Reopen it before saving.' };
        }
      } else {
        const previous = await CustomerOrder.findOne({ created_by: req.admin._id, draft_key: idempotency_key }).select('unique_id revision +draft_hash').session(session).lean();
        if (previous?.draft_hash === draft_hash) return { id: previous._id, unique_id: previous.unique_id, revision: previous.revision, repeated: true };
        if (previous) return { status: 409, code: 'KEY_REUSED', message: `This form was already saved as ${previous.unique_id}. Open that order to change it.` };
      }
      const quote = await quote_customer_order({ customer_id, customer_address_id, warehouse_id, items }, { session });
      if (quote.fields) return { fields: quote.fields };
      const values = { ...quote.values, notes, updated_by: req.admin._id };
      let order = before;
      if (before) {
        const updated = await CustomerOrder.updateOne({ _id: before._id, status: 0, revision: before.revision }, { $set: values, $inc: { revision: 1 } }, { session, runValidators: true });
        if (!updated.modifiedCount) throw new Error('The draft revision changed while saving.');
      } else {
        const counter = await counters.findOneAndUpdate({ _id: 'customer_order' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        [order] = await CustomerOrder.create([{ ...values, unique_id: 'ORD-' + counter.sequence, source: 'ADMIN', order_type: 'ONE_TIME', created_by: req.admin._id,
          draft_key: idempotency_key, draft_hash }], { session });
      }
      const states = [];
      for (const row of [before, values]) {
        if (!row) {
          states.push(null);
          continue;
        }
        states.push({ unique_id: order.unique_id, status: 0, customer_id: row.customer_id, customer_address_id: row.customer_address_id, delivery_route_id: row.delivery_route_id,
          warehouse_id: row.warehouse_id, items: row.items.map((item) => ({ product_id: item.product_id, quantity_base: item.quantity_base, unit_price_cents: item.unit_price_cents })),
          subtotal_cents: row.subtotal_cents, delivery_fee_cents: row.delivery_fee_cents, total_amount_cents: row.total_amount_cents });
      }
      let action = 'customer_order_created';
      let location = regional_fields(values);
      if (before) {
        action = 'customer_order_updated';
        // A log that covers two regions stays visible to global administrators only.
        if (String(before.region_id) !== String(values.region_id)) location = regional_fields(null);
      }
      await ActivityLog.create([{ ...location, admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'customer_order',
        target_id: order._id, before: states[0], after: states[1], request_id: req.id }], { session });
      return { id: order._id, unique_id: order.unique_id, revision: (before?.revision ?? -1) + 1, issues: quote.issues };
    });
  } finally {
    await session.endSession();
  }
  if (result.fields) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: Object.values(result.fields)[0], fields: result.fields } });
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  let status = 201;
  if (editing || result.repeated) status = 200;
  return res.status(status).json({ success: true, data: { id: result.id, unique_id: result.unique_id, revision: result.revision, issues: result.issues ?? [] } });
}

export async function confirm_customer_order(req, res) {
  if (req.is('application/x-www-form-urlencoded')) return customer_order_details(req, res);
  const { id, revision, quote_hash, idempotency_key } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(id) || !Number.isSafeInteger(revision) || typeof quote_hash !== 'string' || !/^[a-f0-9]{64}$/.test(quote_hash) ||
      typeof idempotency_key !== 'string' || !key_pattern.test(idempotency_key)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Reopen the order to confirm it.' } });
  }
  const confirm_hash = createHash('sha256').update(JSON.stringify([revision, quote_hash])).digest('hex');
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const order = await CustomerOrder.findById(id).select('+confirm_key +confirm_hash').session(session).lean();
      if (!order) return { status: 404, code: 'NOT_FOUND', message: 'Customer order not found.' };
      if (order.confirm_key === idempotency_key) {
        if (order.confirm_hash === confirm_hash && order.confirmed_by.equals(req.admin._id)) return { order };
        return { status: 409, code: 'KEY_REUSED', message: 'This submission was already used. Reopen the order to continue.' };
      }
      if (order.status !== 0 || order.revision !== revision) {
        return { status: 409, code: 'ORDER_CHANGED', message: 'This order changed or is no longer a draft. Reopen it to continue.' };
      }
      const now = new Date();
      const quote = await quote_customer_order({ ...order, items: order.items.map((item) => ({ product_id: item.product_id, quantity_base: item.quantity_base })) }, { now, session });
      if (quote.fields) return { status: 409, code: 'ORDER_NOT_READY', message: Object.values(quote.fields)[0] };
      const { values, issues } = quote;
      if (quote.quote_hash !== quote_hash) {
        return { status: 409, code: 'QUOTE_CHANGED', message: 'The price, delivery fee or order details changed. Review the updated total before confirming.',
          quote: { quote_hash: quote.quote_hash, subtotal_cents: values.subtotal_cents, delivery_fee_cents: values.delivery_fee_cents, total_amount_cents: values.total_amount_cents, currency: values.currency } };
      }
      if (issues.length) return { status: 409, code: issues[0].code, message: issues[0].message, issues };

      // Write to every record the quote relied on, so a concurrent change to one of them conflicts with this confirmation.
      const lock = [{ $inc: { __v: 1 } }, { session, timestamps: false }];
      await City.updateOne({ _id: values.city_id }, ...lock);
      await Customer.updateOne({ _id: values.customer_id }, ...lock);
      await Warehouse.updateOne({ _id: values.warehouse_id }, ...lock);
      await Product.updateMany({ _id: { $in: values.items.map((item) => item.product_id) } }, ...lock);
      const items = await reserve_order_stock({ order, items: values.items, batches: quote.batches, admin_id: req.admin._id, session });
      const updated = await CustomerOrder.updateOne({ _id: order._id, status: 0, revision }, {
        $set: { ...values, items, status: 1, confirmed_at: now, confirmed_by: req.admin._id, updated_by: req.admin._id, confirm_key: idempotency_key, confirm_hash }, $inc: { revision: 1 },
      }, { session, runValidators: true });
      if (!updated.modifiedCount) throw new Error('The order revision changed during confirmation.');
      const reservations = [];
      for (const item of items) for (const row of item.allocations) reservations.push({ product_id: item.product_id, batch_id: row.batch_id, quantity_base: row.quantity_base });
      await ActivityLog.create([{ ...regional_fields(values), admin_id: req.admin._id, admin_name: req.admin.name, action: 'customer_order_confirmed', target_type: 'customer_order',
        target_id: order._id, request_id: req.id, before: { unique_id: order.unique_id, status: 0, total_amount_cents: order.total_amount_cents },
        after: { unique_id: order.unique_id, status: 1, subtotal_cents: values.subtotal_cents, delivery_fee_cents: values.delivery_fee_cents, total_amount_cents: values.total_amount_cents,
          currency: values.currency, warehouse_id: values.warehouse_id, reservations } }], { session });
      return { order: { ...order, status: 1 } };
    });
  } finally {
    await session.endSession();
  }
  if (result.message) {
    return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message, quote: result.quote, issues: result.issues } });
  }
  return res.json({ success: true, data: { id: result.order._id, unique_id: result.order.unique_id, status: result.order.status } });
}

export async function cancel_customer_order(req, res) {
  const { id, revision, idempotency_key } = req.body ?? {};
  let reason = req.body?.reason;
  if (typeof reason === 'string') reason = reason.trim();
  if (!mongoose.isObjectIdOrHexString(id) || !Number.isSafeInteger(revision) || typeof idempotency_key !== 'string' || !key_pattern.test(idempotency_key) ||
      typeof reason !== 'string' || reason.length < 3 || reason.length > 500) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter a cancellation reason of 3–500 characters.' } });
  }
  const cancel_hash = createHash('sha256').update(JSON.stringify([revision, reason])).digest('hex');
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const order = await CustomerOrder.findById(id).select('+cancel_key +cancel_hash').session(session).lean();
      if (!order) return { status: 404, code: 'NOT_FOUND', message: 'Customer order not found.' };
      if (order.cancel_key === idempotency_key) {
        if (order.cancel_hash === cancel_hash && order.cancelled_by.equals(req.admin._id)) return { order };
        return { status: 409, code: 'KEY_REUSED', message: 'This submission was already used. Reopen the order to continue.' };
      }
      if (![0, 1].includes(order.status) || order.revision !== revision) {
        return { status: 409, code: 'ORDER_CHANGED', message: 'The order changed or cannot be cancelled.' };
      }
      const updated = await CustomerOrder.updateOne({ _id: order._id, status: order.status, revision }, {
        $set: { status: 2, cancellation_reason: reason, cancelled_at: new Date(), cancelled_by: req.admin._id, updated_by: req.admin._id, cancel_key: idempotency_key, cancel_hash },
        $inc: { revision: 1 },
      }, { session, runValidators: true });
      if (!updated.modifiedCount) throw new Error('The order revision changed during cancellation.');
      const released = [];
      if (order.status === 1) {
        for (const row of await release_order_stock({ order, admin_id: req.admin._id, notes: reason, session })) released.push({ batch_id: row.batch_id, quantity_base: row.quantity_base });
      }
      await ActivityLog.create([{ ...regional_fields(order), admin_id: req.admin._id, admin_name: req.admin.name, action: 'customer_order_cancelled', target_type: 'customer_order',
        target_id: order._id, request_id: req.id, before: { unique_id: order.unique_id, status: order.status }, after: { unique_id: order.unique_id, status: 2, reason, released } }], { session });
      return { order: { ...order, status: 2 } };
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  return res.json({ success: true, data: { id: result.order._id, unique_id: result.order.unique_id, status: result.order.status } });
}
