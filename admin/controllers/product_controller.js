import mongoose from 'mongoose';
import { City } from '../../shared/models/city.js';
import { Product } from '../../shared/models/product.js';
import { Category } from '../../shared/models/category.js';
import { Unit } from '../../shared/models/unit.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { get_current_prices } from '../../shared/services/pricing.js';

const page_size = 20;
const search_fields = { sku: 'SKU', name_en: 'English name', name_so: 'Somali name' };
const sku_pattern = /^[A-Z0-9][A-Z0-9_-]{1,39}$/;
const max_qty = 100_000_000;
const product_fields = 'name_en name_so sku category_id selling_unit_id minimum_qty_base increment_qty_base description image_key '
  + 'low_stock_threshold_base storage_guidance allow_one_time_order allow_recurring_order allow_business_order allow_no_expiry is_active';
const unit_fields = 'name_en code unit_type allow_decimal base_unit conversion_factor is_active';

export async function list_product(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const category_id = mongoose.isValidObjectId(String(input.category_id || '')) ? String(input.category_id) : '';
  const selling_unit_id = mongoose.isValidObjectId(String(input.selling_unit_id || '')) ? String(input.selling_unit_id) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (category_id) filter.category_id = category_id;
  if (selling_unit_id) filter.selling_unit_id = selling_unit_id;

  const [products, total, categories, units, cities] = await Promise.all([
    Product.find(filter).select('name_en name_so sku category_id selling_unit_id minimum_qty_base image_key is_active created_at')
      .populate('category_id', 'name_en').populate('selling_unit_id', unit_fields)
      .sort({ created_at: -1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    Product.countDocuments(filter),
    Category.find({}).select('name_en').sort({ sort_order: 1, name_en: 1 }).lean(),
    Unit.find({}).select('code name_en').sort({ code: 1 }).lean(),
    City.find().select('name_en code').sort({ name_en: 1 }).lean(),
  ]);
  const city = input.city_id ? cities.find((row) => String(row._id) === input.city_id) : cities[0];
  const city_id = city?._id || null;
  const prices = await get_current_prices(products.map((product) => product._id), new Date(), city_id);
  return res.render('product/product_list', {
    title: 'Product List', products, categories, units, cities, prices, search_fields,
    filters: { q, search_by, status, category_id, selling_unit_id, city_id: city_id ? String(city_id) : '' },
    page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_product(req, res) {
  const [categories, units] = await Promise.all([
    Category.find({ is_active: true }).select('name_en').sort({ sort_order: 1, name_en: 1 }).lean(),
    Unit.find({ is_active: true }).select(unit_fields).sort({ code: 1 }).lean(),
  ]);
  return res.render('product/add_product', { title: 'Add Product', active_url: '/product_list', target: null, categories, units });
}

export async function edit_product(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await Product.findById(id).select(product_fields).lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Product not found.' });
  const [categories, units, has_prices, has_batches] = await Promise.all([
    Category.find({ $or: [{ is_active: true }, { _id: target.category_id }] }).select('name_en is_active').sort({ sort_order: 1, name_en: 1 }).lean(),
    Unit.find({ $or: [{ is_active: true }, { _id: target.selling_unit_id }] }).select(unit_fields).sort({ code: 1 }).lean(),
    ProductPrice.exists({ product_id: target._id }),
    InventoryBatch.exists({ product_id: target._id }),
  ]);
  return res.render('product/add_product', {
    title: 'Edit Product', active_url: '/product_list', target, categories, units, unit_locked: Boolean(has_prices ?? has_batches), has_prices: Boolean(has_prices),
  });
}

export async function product_details(req, res) {
  const id = String(req.body?.id ?? '');
  const product = mongoose.isValidObjectId(id)
    ? await Product.findById(id).select(`${product_fields} created_at updated_at`)
      .populate('category_id', 'name_en name_so is_active').populate('selling_unit_id', unit_fields).lean()
    : null;
  if (!product) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Product not found.' });
  const city_id = String(req.body?.city_id ?? '');
  const city = city_id && !mongoose.isValidObjectId(city_id) ? null : await City.findOne(city_id ? { _id: city_id } : { is_active: true }).sort({ name_en: 1, _id: 1 }).select('name_en').lean();
  const prices = await get_current_prices([product._id], new Date(), city?._id || null);
  return res.render('product/product_details', { title: 'Product Details', active_url: '/product_list', product, city, current: prices[String(product._id)] || {} });
}

export async function save_product_details(req, res) {
  const body = req.body || {};
  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    sku: String(body.sku || '').trim().toUpperCase(),
    category_id: String(body.category_id || ''),
    selling_unit_id: String(body.selling_unit_id || ''),
    minimum_qty_base: Number(body.minimum_qty_base),
    increment_qty_base: Number(body.increment_qty_base),
    low_stock_threshold_base: Number(body.low_stock_threshold_base || 0),
    description: String(body.description || '').trim().slice(0, 1000) || null,
    storage_guidance: String(body.storage_guidance || '').trim().slice(0, 500) || null,
    allow_one_time_order: body.allow_one_time_order === true || body.allow_one_time_order === 'true',
    allow_recurring_order: body.allow_recurring_order === true || body.allow_recurring_order === 'true',
    allow_business_order: body.allow_business_order === true || body.allow_business_order === 'true',
    allow_no_expiry: body.allow_no_expiry === true,
    is_active: body.is_active === undefined ? true : body.is_active === true || body.is_active === 'true' || body.is_active === '1',
  };

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!sku_pattern.test(values.sku)) fields.sku = 'Use 2-40 capital letters, digits, - or _.';
  else if (await Product.exists({ sku: values.sku })) fields.sku = 'Another product already uses this SKU.';
  const [category, unit] = await Promise.all([
    mongoose.isValidObjectId(values.category_id) ? Category.findOne({ _id: values.category_id, is_active: true }).select('_id').lean() : null,
    mongoose.isValidObjectId(values.selling_unit_id) ? Unit.findOne({ _id: values.selling_unit_id, is_active: true }).select(unit_fields).lean() : null,
  ]);
  if (!category) fields.category_id = 'Choose an active category.';
  if (!unit) fields.selling_unit_id = 'Choose an active selling unit.';
  if (!Number.isSafeInteger(values.minimum_qty_base) || values.minimum_qty_base < 1 || values.minimum_qty_base > max_qty) {
    fields.minimum_qty_base = 'Use a whole number of base units (grams or pieces), at least 1.';
  }
  if (!Number.isSafeInteger(values.increment_qty_base) || values.increment_qty_base < 1 || values.increment_qty_base > max_qty) {
    fields.increment_qty_base = 'Use a whole number of base units (grams or pieces), at least 1.';
  }
  if (!Number.isSafeInteger(values.low_stock_threshold_base) || values.low_stock_threshold_base < 0 || values.low_stock_threshold_base > max_qty) {
    fields.low_stock_threshold_base = 'Use a whole number of base units, 0 or more.';
  }
  if (unit && (unit.unit_type === 'COUNT' || !unit.allow_decimal)) {
    const step = unit.conversion_factor;
    if (!fields.minimum_qty_base && values.minimum_qty_base % step !== 0) fields.minimum_qty_base = `Must be whole ${unit.code}: a multiple of ${step} ${unit.base_unit}.`;
    if (!fields.increment_qty_base && values.increment_qty_base % step !== 0) fields.increment_qty_base = `Must be whole ${unit.code}: a multiple of ${step} ${unit.base_unit}.`;
  }
  if (!fields.minimum_qty_base && !fields.increment_qty_base && values.minimum_qty_base % values.increment_qty_base !== 0) {
    fields.minimum_qty_base = 'The minimum quantity must be a multiple of the increment.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  let product;
  try {
    product = await Product.create(values);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another product already uses this SKU.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'product_created', target_type: 'product', target_id: product._id,
    before: null, after: values, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(product._id) } });
}

export async function update_product_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Product.findById(id).select(product_fields + ' __v').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Product not found.' }, request_id: req.id });

  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    sku: String(body.sku || '').trim().toUpperCase(),
    category_id: String(body.category_id || ''),
    selling_unit_id: String(body.selling_unit_id || ''),
    minimum_qty_base: Number(body.minimum_qty_base),
    increment_qty_base: Number(body.increment_qty_base),
    low_stock_threshold_base: Number(body.low_stock_threshold_base || 0),
    description: String(body.description || '').trim().slice(0, 1000) || null,
    storage_guidance: String(body.storage_guidance || '').trim().slice(0, 500) || null,
    allow_one_time_order: body.allow_one_time_order === true || body.allow_one_time_order === 'true',
    allow_recurring_order: body.allow_recurring_order === true || body.allow_recurring_order === 'true',
    allow_business_order: body.allow_business_order === true || body.allow_business_order === 'true',
  };
  if (body.allow_no_expiry !== undefined) values.allow_no_expiry = body.allow_no_expiry === true;

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!sku_pattern.test(values.sku)) fields.sku = 'Use 2-40 capital letters, digits, - or _.';
  else if (await Product.exists({ sku: values.sku, _id: { $ne: before._id } })) fields.sku = 'Another product already uses this SKU.';
  if (values.selling_unit_id !== String(before.selling_unit_id)) {
    if (await ProductPrice.exists({ product_id: before._id })) fields.selling_unit_id = 'The selling unit cannot change after prices are set: prices are per selling unit.';
    else if (await InventoryBatch.exists({ product_id: before._id })) fields.selling_unit_id = 'The selling unit cannot change after inventory is received.';
  }
  const [category, unit] = await Promise.all([
    mongoose.isValidObjectId(values.category_id) ? Category.findOne({ _id: values.category_id, is_active: true }).select('_id').lean() : null,
    mongoose.isValidObjectId(values.selling_unit_id) ? Unit.findOne({ _id: values.selling_unit_id, is_active: true }).select(unit_fields).lean() : null,
  ]);
  if (!category) fields.category_id = 'Choose an active category.';
  if (!unit) fields.selling_unit_id = 'Choose an active selling unit.';
  if (!Number.isSafeInteger(values.minimum_qty_base) || values.minimum_qty_base < 1 || values.minimum_qty_base > max_qty) {
    fields.minimum_qty_base = 'Use a whole number of base units (grams or pieces), at least 1.';
  }
  if (!Number.isSafeInteger(values.increment_qty_base) || values.increment_qty_base < 1 || values.increment_qty_base > max_qty) {
    fields.increment_qty_base = 'Use a whole number of base units (grams or pieces), at least 1.';
  }
  if (!Number.isSafeInteger(values.low_stock_threshold_base) || values.low_stock_threshold_base < 0 || values.low_stock_threshold_base > max_qty) {
    fields.low_stock_threshold_base = 'Use a whole number of base units, 0 or more.';
  }
  if (unit && (unit.unit_type === 'COUNT' || !unit.allow_decimal)) {
    const step = unit.conversion_factor;
    if (!fields.minimum_qty_base && values.minimum_qty_base % step !== 0) fields.minimum_qty_base = `Must be whole ${unit.code}: a multiple of ${step} ${unit.base_unit}.`;
    if (!fields.increment_qty_base && values.increment_qty_base % step !== 0) fields.increment_qty_base = `Must be whole ${unit.code}: a multiple of ${step} ${unit.base_unit}.`;
  }
  if (!fields.minimum_qty_base && !fields.increment_qty_base && values.minimum_qty_base % values.increment_qty_base !== 0) {
    fields.minimum_qty_base = 'The minimum quantity must be a multiple of the increment.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  try {
    const updated = await Product.updateOne({ _id: before._id, __v: before.__v ?? { $exists: false } }, { $set: values, $inc: { __v: 1 } });
    if (!updated.matchedCount) return res.status(409).json({ success: false, error: { code: 'PRODUCT_CHANGED', message: 'The product changed. Reload it before saving.' } });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another product already uses this SKU.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'product_updated', target_type: 'product', target_id: before._id,
    before, after: values, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_product_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  const before = mongoose.isValidObjectId(id) ? await Product.findById(id).select('is_active category_id selling_unit_id').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Product not found.' }, request_id: req.id });
  if (value !== 'true' && value !== 'false') {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  if (is_active) {
    const [category_ok, unit_ok] = await Promise.all([
      Category.exists({ _id: before.category_id, is_active: true }),
      Unit.exists({ _id: before.selling_unit_id, is_active: true }),
    ]);
    if (!category_ok || !unit_ok) {
      return res.status(409).json({ success: false, error: { code: 'INACTIVE_REFERENCE', message: 'Activate the product\'s category and selling unit first.' }, request_id: req.id });
    }
  }
  await Product.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'product_status_changed', target_type: 'product', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, is_active } });
}
