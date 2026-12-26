import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { District } from '../../shared/models/district.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { name: 'District name', unique_id: 'District ID' };
const in_use_message = 'Deactivate the active delivery routes and warehouses of this district first.';

export async function list_district(req, res) {
  const input = req.query;
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', country_id: '', region_id: '', city_id: '', status: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  if (typeof input.city_id === 'string' && mongoose.isObjectIdOrHexString(input.city_id)) {
    filters.city_id = input.city_id;
    filter.city_id = input.city_id;
  }
  if (['0', '1'].includes(input.status)) {
    filters.status = input.status;
    filter.is_active = input.status === '1';
  }
  if (filters.q) {
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [];
    for (const field of Object.keys(search_fields)) if (['', field].includes(filters.search_by)) filter.$or.push({ [field]: pattern });
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  const [districts, total, cities, geography] = await Promise.all([
    District.find(filter).populate('country_id region_id city_id', 'name_en').sort({ name: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean(),
    District.countDocuments(filter),
    City.find().select('name_en country_id region_id').sort('name_en').lean(),
    geography_options(),
  ]);
  return res.render('district/district_list', { title: 'Districts', districts, total, page, pages: Math.max(1, Math.ceil(total / 20)), filters, search_fields, cities, geography });
}

export async function district_form(req, res) {
  const id = req.body?.id;
  let district = null;
  if (req.path === '/edit_district') {
    if (mongoose.isObjectIdOrHexString(id)) district = await District.findById(id).lean();
    if (!district) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'District not found.' });
  }
  const city_filter = { is_active: true };
  if (district) {
    delete city_filter.is_active;
    city_filter._id = district.city_id;
  }
  const [cities, geography] = await Promise.all([
    City.find(city_filter).select('name_en country_id region_id').sort('name_en').lean(), geography_options(!district),
  ]);
  let title = 'Add District';
  if (district) title = `Edit District — ${district.unique_id}`;
  return res.render('district/district_form', { title, active_url: '/district_list', district, cities, geography });
}

export async function save_district(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_district_details';
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'District not found.' } });
  const fields = {};
  let name = '';
  if (typeof body.name === 'string') name = body.name.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 100) fields.name = 'Enter a district name of up to 100 characters.';
  if (!editing && !mongoose.isObjectIdOrHexString(body.city_id)) fields.city_id = 'Choose a city.';
  if (typeof body.is_active !== 'boolean') fields.is_active = 'Choose an active status.';
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields } });

  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: 'district' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      let city_id = body.city_id;
      if (editing) {
        before = await District.findById(body.id).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'District not found.' };
        city_id = before.city_id;
      }
      const city = await City.findById(city_id).select('country_id region_id is_active').session(session).lean();
      if (!city?.region_id || (!before && !city.is_active)) return { fields: { city_id: 'Choose an active city.' } };
      if (before?.is_active && !body.is_active) {
        const route = await DeliveryRoute.exists({ is_active: true, $or: [{ source_district_id: before._id }, { destination_district_id: before._id }] }).session(session);
        const warehouse = await Warehouse.exists({ is_active: true, district_id: before._id }).session(session);
        if (route || warehouse) return { status: 409, code: 'DISTRICT_IN_USE', message: in_use_message };
      }
      // Write to the city so concurrent route, address and order changes conflict with this one.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      const values = { name, is_active: body.is_active, updated_by: req.admin._id };
      let district = before;
      let action = 'district_updated';
      if (before) await District.updateOne({ _id: before._id }, { $set: values }, { session, runValidators: true });
      else {
        action = 'district_created';
        const counter = await counters.findOneAndUpdate({ _id: 'district' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        [district] = await District.create([{ ...values, ...regional_fields(city), city_id: city._id, unique_id: 'DST-' + counter.sequence, created_by: req.admin._id }], { session });
      }
      let old = null;
      if (before) old = { name: before.name, is_active: before.is_active };
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'district', target_id: district._id, before: old,
        after: { unique_id: district.unique_id, city_id: city._id, name, is_active: body.is_active }, request_id: req.id, ...regional_fields(city),
      }], { session });
      return { id: district._id, unique_id: district.unique_id };
    });
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.name) throw error;
    const message = 'This city already has a district with this name.';
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message, fields: { name: message } } });
  } finally {
    await session.endSession();
  }
  if (result.fields) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: result.fields } });
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data: { id: result.id, unique_id: result.unique_id } });
}

export async function update_district_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  if (!mongoose.isObjectIdOrHexString(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid district and status.' } });
  }
  const is_active = value === 'true';
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const before = await District.findById(id).session(session).lean();
      if (!before) return { status: 404, code: 'NOT_FOUND', message: 'District not found.' };
      if (before.is_active === is_active) return { status: 409, code: 'DISTRICT_CHANGED', message: 'The district already has this status.' };
      if (!is_active) {
        const route = await DeliveryRoute.exists({ is_active: true, $or: [{ source_district_id: before._id }, { destination_district_id: before._id }] }).session(session);
        const warehouse = await Warehouse.exists({ is_active: true, district_id: before._id }).session(session);
        if (route || warehouse) return { status: 409, code: 'DISTRICT_IN_USE', message: in_use_message };
      }
      await City.updateOne({ _id: before.city_id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      await District.updateOne({ _id: before._id }, { $set: { is_active, updated_by: req.admin._id } }, { session });
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'district_status_changed', target_type: 'district', target_id: before._id,
        before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
      }], { session });
      return {};
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  return res.json({ success: true, data: { id, is_active } });
}
