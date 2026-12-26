import mongoose from 'mongoose';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { District } from '../../shared/models/district.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { name: 'Name', code: 'Code', city: 'City' };
const warehouse_fields = 'name code address city city_id district_id contact_name contact_phone description is_active';
const phone_pattern = /^\+?[0-9 ]{7,20}$/;

export async function list_warehouse(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  const location = geography_filter(input, filter);
  const city_id = mongoose.isObjectIdOrHexString(input.city_id) ? input.city_id : '';
  if (city_id) filter.city_id = city_id;
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
    if (!search_by || search_by === 'city') {
      const city_ids = await City.distinct('_id', { $or: [{ name_en: pattern }, { name_so: pattern }, { code: pattern }] });
      filter.$or.push({ city_id: { $in: city_ids } });
    }
  }
  if (status) filter.is_active = status === '1';

  const [warehouses, total, city_options] = await Promise.all([
    Warehouse.find(filter).select(`${warehouse_fields} created_at`).populate('city_id', 'name_en').populate('district_id', 'name').sort({ name: 1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    Warehouse.countDocuments(filter),
    City.find().select('name_en country_id region_id').sort('name_en').lean(),
  ]);
  return res.render('warehouse/warehouse_list', {
    title: 'Warehouse List', warehouses, city_options, search_fields, filters: { q, search_by, status, city_id, ...location }, geography: await geography_options(), page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_warehouse(req, res) {
  const [cities, districts, geography] = await Promise.all([
    City.find({ is_active: true }).select('name_en country_id region_id').sort({ name_en: 1 }).lean(),
    District.find({ is_active: true }).select('name city_id country_id region_id').sort('name').lean(), geography_options(true),
  ]);
  return res.render('warehouse/add_warehouse', { title: 'Add Warehouse', active_url: '/warehouse_list', target: null, cities, districts, geography });
}

export async function edit_warehouse(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await Warehouse.findById(id).select(warehouse_fields + ' country_id region_id').lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Warehouse not found.' });
  const [cities, districts, geography] = await Promise.all([
    City.find({ $or: [{ is_active: true }, { _id: target.city_id }] }).select('name_en is_active country_id region_id').sort({ name_en: 1 }).lean(),
    District.find({ $or: [{ is_active: true }, { _id: target.district_id }] }).select('name is_active city_id country_id region_id').sort('name').lean(), geography_options(),
  ]);
  return res.render('warehouse/add_warehouse', { title: 'Edit Warehouse', active_url: '/warehouse_list', target, cities, districts, geography });
}

export async function save_warehouse_details(req, res) {
  const body = req.body || {};
  const values = {
    name: String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    address: String(body.address || '').trim().slice(0, 300) || null,
    city_id: String(body.city_id || ''),
    district_id: String(body.district_id ?? ''),
    contact_name: String(body.contact_name || '').trim().slice(0, 100) || null,
    contact_phone: String(body.contact_phone || '').trim() || null,
    description: String(body.description || '').trim().slice(0, 500) || null,
    is_active: body.is_active === undefined ? true : body.is_active === true || body.is_active === 'true' || body.is_active === '1',
  };

  const fields = {};
  if (!values.name) fields.name = 'Enter the warehouse name.';
  const city = mongoose.isObjectIdOrHexString(values.city_id) && await City.findOne({ _id: values.city_id, is_active: true }).select('country_id region_id').lean();
  if (!city?.region_id) fields.city_id = 'Choose an active city with a region.';
  Object.assign(values, regional_fields(city));
  let district = null;
  if (city && mongoose.isObjectIdOrHexString(values.district_id)) district = await District.exists({ _id: values.district_id, city_id: city._id, is_active: true });
  if (!district) fields.district_id = 'Choose an active district in this city.';
  if (values.contact_phone && !phone_pattern.test(values.contact_phone)) fields.contact_phone = 'Use digits, spaces and an optional leading +.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const counters = mongoose.connection.db.collection('counters');
  do {
    const counter = await counters.findOneAndUpdate({ _id: 'warehouse' }, { $inc: { sequence: 1 } }, { upsert: true, returnDocument: 'after' });
    values.code = 'WRH-' + counter.sequence;
  } while (await Warehouse.exists({ code: values.code }));

  let warehouse;
  try {
    warehouse = await Warehouse.create(values);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another warehouse already uses this code.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'warehouse_created', target_type: 'warehouse', target_id: warehouse._id,
    before: null, after: values, request_id: req.id, ...regional_fields(values),
  });
  return res.status(201).json({ success: true, data: { id: String(warehouse._id), code: warehouse.code } });
}

export async function update_warehouse_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Warehouse.findById(id).select(warehouse_fields + ' __v').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Warehouse not found.' }, request_id: req.id });

  const values = {
    name: String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    address: String(body.address || '').trim().slice(0, 300) || null,
    city_id: String(body.city_id || ''),
    district_id: String(body.district_id ?? ''),
    contact_name: String(body.contact_name || '').trim().slice(0, 100) || null,
    contact_phone: String(body.contact_phone || '').trim() || null,
    description: String(body.description || '').trim().slice(0, 500) || null,
  };

  const fields = {};
  if (!values.name) fields.name = 'Enter the warehouse name.';
  let city;
  const changing_city = String(before.city_id) !== values.city_id;
  if (mongoose.isValidObjectId(values.city_id)) city = await City.findById(values.city_id).select('is_active country_id region_id').lean();
  if (!city) fields.city_id = 'Choose an active city.';
  else if (changing_city) {
    if (!city.is_active || !city.region_id) fields.city_id = 'Choose an active city with a region.';
    else if (before.city_id && await StorageZone.exists({ warehouse_id: before._id })) {
      fields.city_id = 'Move the storage zones before changing this warehouse’s city.';
    }
    else if (await PurchaseOrder.exists({ warehouse_id: before._id })) fields.city_id = 'A warehouse with purchase history requires a controlled migration.';
  }
  let district = null;
  if (city && mongoose.isObjectIdOrHexString(values.district_id)) district = await District.findOne({ _id: values.district_id, city_id: city._id }).select('is_active').lean();
  if (!district || (!district.is_active && String(before.district_id) !== values.district_id)) fields.district_id = 'Choose an active district in this city.';
  if (values.contact_phone && !phone_pattern.test(values.contact_phone)) fields.contact_phone = 'Use digits, spaces and an optional leading +.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const filter = { _id: before._id, __v: before.__v ?? { $exists: false } };
  Object.assign(values, regional_fields(city));
  const updated = await Warehouse.updateOne(filter, { $set: values, $inc: { __v: 1 } });
  if (!updated.matchedCount) return res.status(409).json({ success: false, error: { code: 'WAREHOUSE_CHANGED', message: 'The warehouse changed. Reload it and try again.' } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'warehouse_updated', target_type: 'warehouse', target_id: before._id,
    before, after: { ...values, code: before.code }, request_id: req.id, ...regional_fields(changing_city ? null : values),
  });
  return res.json({ success: true, data: { id } });
}

export async function update_warehouse_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  const before = mongoose.isValidObjectId(id) ? await Warehouse.findById(id).select('is_active country_id region_id').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Warehouse not found.' }, request_id: req.id });
  if (value !== 'true' && value !== 'false') {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  await Warehouse.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'warehouse_status_changed', target_type: 'warehouse', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
  });
  return res.json({ success: true, data: { id, is_active } });
}
