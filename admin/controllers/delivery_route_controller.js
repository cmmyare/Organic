import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { District } from '../../shared/models/district.js';
import { parse_scaled_decimal } from '../../shared/services/procurement.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { source_district_id: 'Source district', destination_district_id: 'Destination district' };
const max_amount_cents = 999_999_999;

export async function list_delivery_route(req, res) {
  const input = req.query;
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', country_id: '', region_id: '', city_id: '', source_district_id: '', destination_district_id: '', status: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  for (const field of ['city_id', 'source_district_id', 'destination_district_id']) {
    if (typeof input[field] !== 'string' || !mongoose.isObjectIdOrHexString(input[field])) continue;
    filters[field] = input[field];
    filter[field] = input[field];
  }
  if (['0', '1'].includes(input.status)) {
    filters.status = input.status;
    filter.is_active = input.status === '1';
  }
  if (filters.q) {
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const matches = await District.distinct('_id', { name: pattern });
    filter.$or = [];
    for (const field of Object.keys(search_fields)) if (['', field].includes(filters.search_by)) filter.$or.push({ [field]: { $in: matches } });
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  const [routes, total, cities, districts, geography] = await Promise.all([
    DeliveryRoute.find(filter).populate('country_id region_id city_id', 'name_en').populate('source_district_id destination_district_id', 'name')
      .sort({ city_id: 1, source_district_id: 1, created_at: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean(),
    DeliveryRoute.countDocuments(filter),
    City.find().select('name_en country_id region_id').sort('name_en').lean(),
    District.find().select('name city_id country_id region_id').populate('city_id', 'name_en').sort('name').lean(),
    geography_options(),
  ]);
  return res.render('delivery_route/delivery_route_list', { title: 'Delivery Routes', routes, total, page, pages: Math.max(1, Math.ceil(total / 20)), filters, search_fields, cities, districts, geography });
}

export async function delivery_route_form(req, res) {
  const id = req.body?.id;
  let route = null;
  if (req.path === '/edit_delivery_route') {
    if (mongoose.isObjectIdOrHexString(id)) route = await DeliveryRoute.findById(id).lean();
    if (!route) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Delivery route not found.' });
  }
  const city_filter = { is_active: true };
  const district_filter = { is_active: true };
  if (route) {
    delete city_filter.is_active;
    delete district_filter.is_active;
    city_filter._id = route.city_id;
    district_filter._id = { $in: [route.source_district_id, route.destination_district_id] };
  }
  const [cities, districts, geography] = await Promise.all([
    City.find(city_filter).select('name_en currency country_id region_id').sort('name_en').lean(),
    District.find(district_filter).select('name city_id country_id region_id').sort('name').lean(), geography_options(!route),
  ]);
  let title = 'Add Delivery Route';
  if (route) title = 'Edit Delivery Route';
  return res.render('delivery_route/delivery_route_form', { title, active_url: '/delivery_route_list', route, cities, districts, geography });
}

export async function save_delivery_route(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_delivery_route';
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Delivery route not found.' } });
  const fields = {};
  if (!editing) {
    for (const [field, message] of [['city_id', 'Choose a city.'], ['source_district_id', 'Choose the source district.'], ['destination_district_id', 'Choose the destination district.']]) {
      if (!mongoose.isObjectIdOrHexString(body[field])) fields[field] = message;
    }
  }
  const delivery_fee_cents = parse_scaled_decimal(body.delivery_fee, 100);
  if (delivery_fee_cents === null || delivery_fee_cents > max_amount_cents) fields.delivery_fee = 'Enter an amount of zero or more, with up to two decimals.';
  if (typeof body.is_active !== 'boolean') fields.is_active = 'Choose an active status.';
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields } });

  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      let { city_id, source_district_id, destination_district_id } = body;
      if (editing) {
        before = await DeliveryRoute.findById(body.id).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Delivery route not found.' };
        ({ city_id, source_district_id, destination_district_id } = before);
      }
      const city = await City.findById(city_id).select('country_id region_id currency is_active').session(session).lean();
      if (!city?.region_id || (!before && !city.is_active)) return { fields: { city_id: 'Choose an active city.' } };
      const districts = await District.find({ _id: { $in: [source_district_id, destination_district_id] }, city_id: city._id }).select('name is_active').session(session).lean();
      const names = {};
      for (const [field, district_id] of [['source_district_id', source_district_id], ['destination_district_id', destination_district_id]]) {
        const district = districts.find((row) => row._id.equals(district_id));
        if (!district || (body.is_active && !district.is_active)) return { fields: { [field]: 'Choose an active district in this city.' } };
        names[field] = district.name;
      }
      // Write to the city so an order confirmation that is using the old fee conflicts with this change.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      const values = { delivery_fee_cents, currency: city.currency, is_active: body.is_active, updated_by: req.admin._id };
      let route = before;
      let action = 'delivery_route_updated';
      let old = null;
      if (before) {
        old = { delivery_fee_cents: before.delivery_fee_cents, currency: before.currency, is_active: before.is_active };
        await DeliveryRoute.updateOne({ _id: before._id }, { $set: values }, { session, runValidators: true });
      } else {
        action = 'delivery_route_created';
        [route] = await DeliveryRoute.create([{ ...values, ...regional_fields(city), city_id: city._id, source_district_id, destination_district_id, created_by: req.admin._id }], { session });
      }
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'delivery_route', target_id: route._id, before: old, request_id: req.id, ...regional_fields(city),
        after: { city_id: city._id, source_district: names.source_district_id, destination_district: names.destination_district_id, delivery_fee_cents, currency: city.currency, is_active: body.is_active },
      }], { session });
      return { id: route._id };
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const message = 'This route already exists. Edit its price or activate it.';
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message, fields: { destination_district_id: message } } });
  } finally {
    await session.endSession();
  }
  if (result.fields) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: result.fields } });
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data: { id: result.id } });
}

export async function update_delivery_route_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  if (!mongoose.isObjectIdOrHexString(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid route and status.' } });
  }
  const is_active = value === 'true';
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const before = await DeliveryRoute.findById(id).session(session).lean();
      if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Delivery route not found.' };
      if (before.is_active === is_active) return { status: 409, code: 'ROUTE_CHANGED', message: 'The route already has this status.' };
      if (is_active && await District.exists({ _id: { $in: [before.source_district_id, before.destination_district_id] }, is_active: false }).session(session)) {
        return { status: 409, code: 'DISTRICT_INACTIVE', message: 'Activate both districts first.' };
      }
      await City.updateOne({ _id: before.city_id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      await DeliveryRoute.updateOne({ _id: before._id }, { $set: { is_active, updated_by: req.admin._id } }, { session });
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'delivery_route_status_changed', target_type: 'delivery_route', target_id: before._id,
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
