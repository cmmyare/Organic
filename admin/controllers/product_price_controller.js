import mongoose from 'mongoose';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { City } from '../../shared/models/city.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { Category } from '../../shared/models/category.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { price_types, get_current_prices } from '../../shared/services/pricing.js';
import { business_time_to_utc, utc_to_business_input } from '../../shared/utils/business_time.js';

const page_size = 20;
const search_fields = { sku: 'SKU', name_en: 'English name', name_so: 'Somali name' };
const price_inputs = { RETAIL: 'retail_price', WHOLESALE: 'wholesale_price' };
const unit_fields = 'name_en code unit_type base_unit conversion_factor';

export async function list_product_price(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const category_id = mongoose.isValidObjectId(String(input.category_id || '')) ? String(input.category_id) : '';
  const price_type = price_types.includes(String(input.price_type)) ? String(input.price_type) : '';
  const price_status = ['set', 'not_set', 'scheduled'].includes(String(input.price_status)) ? String(input.price_status) : '';
  const from = business_time_to_utc(String(input.from_date || '').slice(0, 10), req.app.locals.timezone);
  const to = business_time_to_utc(String(input.to_date || '').slice(0, 10), req.app.locals.timezone);
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);
  const now = new Date();
  const types = price_type ? [price_type] : price_types;
  const location = {};
  const geo = geography_filter(input, location);
  const cities = await City.find(location).select('name_en code is_active country_id region_id').sort({ name_en: 1 }).lean();
  const selected = input.city_id ? cities.find((city) => String(city._id) === input.city_id) : cities[0];
  const city_id = selected?._id;
  const scope = city_id ? { city_id } : { _id: { $exists: false } };

  const filter = {};
  const id_conditions = [];
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (category_id) filter.category_id = category_id;
  if (price_status === 'set' || price_status === 'not_set') {
    const priced_lists = await Promise.all(types.map((type) => ProductPrice.distinct('product_id', {
      ...scope, price_type: type, effective_from: { $lte: now }, $or: [{ effective_to: null }, { effective_to: { $gt: now } }],
    })));
    const priced_sets = priced_lists.map((list) => new Set(list.map(String)));
    const fully_priced = [...priced_sets[0]].filter((id) => priced_sets.every((set) => set.has(id)));
    id_conditions.push(price_status === 'set' ? { $in: fully_priced } : { $nin: fully_priced });
  }
  if (price_status === 'scheduled') {
    id_conditions.push({ $in: await ProductPrice.distinct('product_id', { ...scope, price_type: { $in: types }, effective_from: { $gt: now } }) });
  }
  if (from || to) {
    const created_at = {};
    if (from) created_at.$gte = from;
    if (to) created_at.$lt = new Date(to.getTime() + 86_400_000);
    id_conditions.push({ $in: await ProductPrice.distinct('product_id', { ...scope, price_type: { $in: types }, created_at }) });
  }
  if (id_conditions.length) filter.$and = id_conditions.map((condition) => ({ _id: condition }));

  const [products, total, categories] = await Promise.all([
    Product.find(filter).select('name_en name_so sku category_id selling_unit_id is_active')
      .populate('category_id', 'name_en').populate('selling_unit_id', unit_fields)
      .sort({ name_en: 1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    Product.countDocuments(filter),
    Category.find({}).select('name_en').sort({ sort_order: 1, name_en: 1 }).lean(),
  ]);
  const product_ids = products.map((product) => product._id);
  const [prices, scheduled_rows, updated_rows] = await Promise.all([
    get_current_prices(product_ids, now, city_id || null),
    ProductPrice.find({ ...scope, product_id: { $in: product_ids }, effective_from: { $gt: now } })
      .select('product_id price_type amount_cents effective_from').sort({ effective_from: 1 }).lean(),
    ProductPrice.aggregate([{ $match: { ...scope, product_id: { $in: product_ids } } }, { $group: { _id: '$product_id', last_updated: { $max: '$created_at' } } }]),
  ]);
  const scheduled = {};
  for (const row of scheduled_rows) {
    scheduled[String(row.product_id)] ??= {};
    scheduled[String(row.product_id)][row.price_type] ??= row;
  }
  const last_updated = Object.fromEntries(updated_rows.map((row) => [String(row._id), row.last_updated]));

  return res.render('product_price/product_price_list', {
    title: 'Product Prices', products, categories, cities, prices, scheduled, last_updated, search_fields, price_types,
    filters: {
      q, search_by, category_id, price_type, price_status, city_id: city_id ? String(city_id) : '', ...geo,
      from_date: from ? String(input.from_date).slice(0, 10) : '', to_date: to ? String(input.to_date).slice(0, 10) : '',
    },
    page, total, pages: Math.max(1, Math.ceil(total / page_size)), geography: await geography_options(),
  });
}

export async function update_product_price(req, res) {
  const id = String(req.body?.id ?? '');
  const cities = await City.find({ is_active: true }).select('name_en timezone currency code').sort({ name_en: 1 }).lean();
  const selected_city = req.body?.city_id;
  const city = selected_city ? cities.find((row) => String(row._id) === selected_city) : cities[0];
  if (!id || !city) {
    const products = await Product.find({}).select('name_en sku is_active').sort({ name_en: 1 }).limit(1000).lean();
    return res.render('product_price/update_product_price', { title: 'Update Product Price', active_url: '/product_price_list', product: null, products, cities, city, selected_product_id: id });
  }

  const product = mongoose.isValidObjectId(id)
    ? await Product.findById(id).select('name_en name_so sku category_id selling_unit_id is_active image_key')
      .populate('category_id', 'name_en').populate('selling_unit_id', unit_fields).lean()
    : null;
  if (!product) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Product not found.' });

  const now = new Date();
  const [prices, scheduled] = await Promise.all([
    get_current_prices([product._id], now, city._id),
    ProductPrice.find({ product_id: product._id, city_id: city._id, effective_from: { $gt: now } }).select('price_type amount_cents effective_from').sort({ effective_from: 1 }).lean(),
  ]);
  return res.render('product_price/update_product_price', {
    title: 'Update Product Price', active_url: '/product_price_list', product, products: [], city, cities,
    current: prices[String(product._id)] || {}, scheduled, now_local: utc_to_business_input(now, city.timezone),
  });
}

export async function save_product_price(req, res) {
  const body = req.body || {};
  const product_id = String(body.product_id || '');
  const product = mongoose.isValidObjectId(product_id) ? await Product.findById(product_id).select('name_en sku').lean() : null;
  if (!product) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Product not found.' }, request_id: req.id });

  const city_id = String(body.city_id || '');
  const city = mongoose.isValidObjectId(city_id) ? await City.findOne({ _id: city_id, is_active: true }).select('currency timezone country_id region_id').lean() : null;
  if (!city?.region_id) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose an active city.', fields: { city_id: 'Choose an active city.' } } });

  const fields = {};
  const changes = [];
  for (const price_type of price_types) {
    const name = price_inputs[price_type];
    const text = String(body[name] ?? '').trim();
    if (!text) continue;
    const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text);
    if (!match) {
      fields[name] = 'Enter dollars with at most 2 decimals, e.g. 0.50.';
      continue;
    }
    const amount_cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    if (amount_cents < 1) {
      fields[name] = 'The price must be greater than zero.';
      continue;
    }
    changes.push({ price_type, amount_cents });
  }
  if (!changes.length && !Object.keys(fields).length) fields.retail_price = 'Enter a new retail or wholesale price.';

  const now = new Date();
  const effective_text = String(body.effective_from || '').trim();
  const requested_from = effective_text ? business_time_to_utc(effective_text, city.timezone) : now;
  if (!requested_from) fields.effective_from = 'Choose a valid date and time.';
  else if (requested_from.getTime() < now.getTime() - 10 * 60_000) fields.effective_from = 'The effective time cannot be in the past.';
  else if (requested_from.getTime() > now.getTime() + 366 * 86_400_000) fields.effective_from = 'Schedule at most one year ahead.';
  const effective_from = requested_from && requested_from > now ? requested_from : now;

  const change_reason = String(body.change_reason || '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (change_reason.length < 3) fields.change_reason = 'Enter the reason for the price change.';

  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const saved = [];
  let conflict = null;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      saved.length = 0;
      conflict = null;
      await Product.updateOne({ _id: product._id }, { $inc: { price_revision: 1 } }, { session });

      const plans = [];
      for (const change of changes) {
        const covering = await ProductPrice.findOne({
          product_id: product._id, city_id: city._id, price_type: change.price_type, effective_from: { $lte: effective_from },
          $or: [{ effective_to: null }, { effective_to: { $gt: effective_from } }],
        }).select('amount_cents effective_from').session(session).lean();
        const next = await ProductPrice.findOne({ product_id: product._id, city_id: city._id, price_type: change.price_type, effective_from: { $gt: effective_from } })
          .select('effective_from').sort({ effective_from: 1 }).session(session).lean();
        if (covering && covering.effective_from.getTime() === effective_from.getTime()) {
          conflict = { field: price_inputs[change.price_type], message: `A ${change.price_type.toLowerCase()} price already starts at this time.` };
        } else if (covering && covering.amount_cents === change.amount_cents) {
          conflict = { field: price_inputs[change.price_type], message: `This is already the ${change.price_type.toLowerCase()} price at that time.` };
        }
        plans.push({ ...change, covering, next });
      }
      if (conflict) throw new Error('price_conflict');

      for (const plan of plans) {
        if (plan.covering) {
          await ProductPrice.updateOne({ _id: plan.covering._id }, { $set: { effective_to: effective_from } }, { session });
        }
        const [row] = await ProductPrice.create([{
          ...regional_fields(city),
          product_id: product._id, city_id: city._id, price_type: plan.price_type, amount_cents: plan.amount_cents,
          previous_amount_cents: plan.covering ? plan.covering.amount_cents : null, currency: city.currency,
          effective_from, effective_to: plan.next ? plan.next.effective_from : null, changed_by: req.admin._id, change_reason,
        }], { session });
        saved.push({ id: String(row._id), price_type: plan.price_type, previous_amount_cents: row.previous_amount_cents, amount_cents: row.amount_cents });
      }

      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'product_price_changed', target_type: 'product_price', target_id: product._id,
        before: Object.fromEntries(saved.map((row) => [row.price_type, row.previous_amount_cents])),
        after: { product: product.sku, city_id: city._id, prices: Object.fromEntries(saved.map((row) => [row.price_type, row.amount_cents])), currency: city.currency, effective_from, change_reason },
        request_id: req.id, ...regional_fields(city),
      }], { session });
    });
  } catch (error) {
    if (error.code === 11000) conflict = { field: 'effective_from', message: 'Another price change for this product was saved at the same time. Reload and try again.' };
    if (!conflict) throw error;
  } finally {
    await session.endSession();
  }
  if (conflict) {
    return res.status(409).json({ success: false, error: { code: 'PRICE_CONFLICT', message: conflict.message, fields: { [conflict.field]: conflict.message } }, request_id: req.id });
  }
  return res.status(201).json({ success: true, data: { product_id, city_id, effective_from, prices: saved } });
}

export async function product_price_history(req, res) {
  const input = { ...req.query, ...req.body };
  const product_id = mongoose.isValidObjectId(String(input.product_id || '')) ? String(input.product_id) : '';
  const price_type = price_types.includes(String(input.price_type)) ? String(input.price_type) : '';
  const from = business_time_to_utc(String(input.from_date || '').slice(0, 10), req.app.locals.timezone);
  const to = business_time_to_utc(String(input.to_date || '').slice(0, 10), req.app.locals.timezone);
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const city_id = input.city_id === 'unassigned' || mongoose.isValidObjectId(String(input.city_id || '')) ? String(input.city_id) : '';
  const filter = {};
  const geo = geography_filter(input, filter);
  if (city_id) filter.city_id = city_id === 'unassigned' ? null : city_id;
  if (product_id) filter.product_id = product_id;
  if (price_type) filter.price_type = price_type;
  if (from || to) filter.effective_from = {};
  if (from) filter.effective_from.$gte = from;
  if (to) filter.effective_from.$lt = new Date(to.getTime() + 86_400_000);

  const [rows, total, products, cities] = await Promise.all([
    ProductPrice.find(filter).populate('product_id', 'name_en sku selling_unit_id').populate('changed_by', 'name').populate('city_id', 'name_en')
      .sort({ effective_from: -1, created_at: -1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    ProductPrice.countDocuments(filter),
    Product.find({}).select('name_en sku').sort({ name_en: 1 }).limit(1000).lean(),
    City.find().select('name_en country_id region_id').sort({ name_en: 1 }).lean(),
  ]);
  return res.render('product_price/product_price_history', {
    title: 'Price History', active_url: '/product_price_list', rows, products, cities, price_types, now: new Date(),
    filters: {
      product_id, price_type, city_id, ...geo,
      from_date: from ? String(input.from_date).slice(0, 10) : '', to_date: to ? String(input.to_date).slice(0, 10) : '',
    },
    page, total, pages: Math.max(1, Math.ceil(total / page_size)), geography: await geography_options(),
  });
}
