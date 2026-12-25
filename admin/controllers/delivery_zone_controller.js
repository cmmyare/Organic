import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { DeliveryZone } from '../../shared/models/delivery_zone.js';
import { calculate_delivery_fee, find_delivery_zone, refresh_address_zones } from '../../shared/services/delivery.js';
import { parse_scaled_decimal } from '../../shared/services/procurement.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';
import { boundaries_overlap, normalize_boundary, parse_coordinate } from '../../shared/utils/geo.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { name: 'Zone name', unique_id: 'Zone ID', description: 'Description' };
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;
const max_amount_cents = 999_999_999;
const pricing_fields = ['delivery_fee_cents', 'minimum_order_amount_cents', 'is_free_delivery_enabled', 'free_delivery_minimum_cents'];

export async function list_delivery_zone(req, res) {
  const input = req.query;
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', from_date: '', to_date: '', country_id: '', region_id: '', city_id: '', status: '', free_delivery: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  if (typeof input.city_id === 'string' && mongoose.isObjectIdOrHexString(input.city_id)) {
    filters.city_id = input.city_id;
    filter.city_id = input.city_id;
  }
  for (const [name, field] of [['status', 'is_active'], ['free_delivery', 'is_free_delivery_enabled']]) {
    if (!['0', '1'].includes(input[name])) continue;
    filters[name] = input[name];
    filter[field] = input[name] === '1';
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
    const pattern = new RegExp(filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    let names = Object.keys(search_fields);
    if (filters.search_by) names = [filters.search_by];
    filter.$or = names.map((field) => ({ [field]: pattern }));
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  const [zones, total, cities, geography] = await Promise.all([
    DeliveryZone.find(filter).select('-boundary -description').populate('country_id region_id city_id', 'name_en')
      .sort({ created_at: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
    DeliveryZone.countDocuments(filter), City.find().select('name_en country_id region_id').sort('name_en').lean(), geography_options(),
  ]);
  return res.render('delivery_zone/delivery_zone_list', { title: 'Delivery Zones', zones, total, page, pages: Math.max(1, Math.ceil(total / 20)), filters, search_fields, cities, geography });
}

export async function delivery_zone_form(req, res) {
  const editing = req.path === '/edit_delivery_zone';
  const id = req.body?.id;
  let zone = null;
  if (editing) {
    if (mongoose.isObjectIdOrHexString(id)) zone = await DeliveryZone.findById(id).lean();
    if (!zone) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Delivery zone not found.' });
  }
  let city_filter = { is_active: true };
  if (zone) city_filter = { _id: zone.city_id };
  const [cities, geography] = await Promise.all([
    City.find(city_filter).select('name_en country_id region_id currency').sort('name_en').lean(), geography_options(!editing),
  ]);
  let title = 'Add Delivery Zone';
  if (zone) title = `Edit Delivery Zone — ${zone.unique_id}`;
  return res.render('delivery_zone/delivery_zone_form', { title, active_url: '/delivery_zone_list', zone, cities, geography, use_map: true });
}

export async function delivery_zone_details(req, res) {
  const id = req.body?.id;
  let zone = null;
  if (mongoose.isObjectIdOrHexString(id)) zone = await DeliveryZone.findById(id).populate('country_id region_id city_id', 'name_en').lean();
  if (!zone) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Delivery zone not found.' });
  const [address_count, activity] = await Promise.all([
    CustomerAddress.countDocuments({ delivery_zone_id: zone._id }),
    ActivityLog.find({ target_type: 'delivery_zone', target_id: zone._id }).select('action admin_name created_at').sort({ created_at: -1 }).limit(20).lean(),
  ]);
  return res.render('delivery_zone/delivery_zone_details', { title: `Delivery Zone — ${zone.unique_id}`, active_url: '/delivery_zone_list', zone, address_count, activity, use_map: true });
}

export async function save_delivery_zone(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_delivery_zone';
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Delivery zone not found.' } });
  const fields = {};
  let name = '';
  if (typeof body.name === 'string') name = body.name.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 100) fields.name = 'Enter a zone name of up to 100 characters.';
  const description = body.description ?? '';
  if (typeof description !== 'string' || description.trim().length > 500) fields.description = 'Use up to 500 characters.';
  if (!editing && !mongoose.isObjectIdOrHexString(body.city_id)) fields.city_id = 'Choose a city.';
  if (typeof body.is_active !== 'boolean') fields.is_active = 'Choose an active status.';
  if (typeof body.is_free_delivery_enabled !== 'boolean') fields.is_free_delivery_enabled = 'Choose whether free delivery is enabled.';
  const delivery_fee_cents = parse_scaled_decimal(body.delivery_fee, 100);
  const minimum_order_amount_cents = parse_scaled_decimal(body.minimum_order_amount, 100);
  if (delivery_fee_cents === null || delivery_fee_cents > max_amount_cents) fields.delivery_fee = 'Enter an amount of 0 or more with at most 2 decimals.';
  if (minimum_order_amount_cents === null || minimum_order_amount_cents > max_amount_cents) {
    fields.minimum_order_amount = 'Enter an amount of 0 or more with at most 2 decimals.';
  }
  let free_delivery_minimum_cents = null;
  if (body.is_free_delivery_enabled === true) {
    free_delivery_minimum_cents = parse_scaled_decimal(body.free_delivery_minimum, 100);
    if (!free_delivery_minimum_cents || free_delivery_minimum_cents > max_amount_cents) {
      fields.free_delivery_minimum = 'Enter an amount above 0 with at most 2 decimals.';
    } else if (free_delivery_minimum_cents < minimum_order_amount_cents) {
      fields.free_delivery_minimum = 'The free delivery amount cannot be below the minimum order amount.';
    }
  }
  const area = normalize_boundary(body.boundary);
  if (area.message) fields.boundary = area.message;
  if (Object.keys(fields).length) {
    let message = 'Check the highlighted fields.';
    if (fields.boundary) message = fields.boundary;
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, fields } });
  }

  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: 'delivery_zone' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      let city_id = body.city_id;
      if (editing) {
        before = await DeliveryZone.findById(body.id).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Delivery zone not found.' };
        city_id = before.city_id;
      }
      const city = await City.findById(city_id).select('country_id region_id currency is_active').session(session).lean();
      if (!city?.region_id || (!before && !city.is_active)) return { fields: { city_id: 'Choose an active city.' } };
      if (before && body.city_id && String(body.city_id) !== String(city._id)) return { fields: { city_id: 'The city of a saved zone cannot change.' } };
      for (const field of ['country_id', 'region_id']) {
        if (body[field] && String(body[field]) !== String(city[field])) return { fields: { [field]: 'This selection does not match the city.' } };
      }
      // Write to the city so concurrent zone and address changes in the same city conflict.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (body.is_active) {
        const zones = await DeliveryZone.find({ city_id: city._id, is_active: true, _id: { $ne: before?._id } }).select('name boundary').session(session).lean();
        for (const zone of zones) {
          if (boundaries_overlap(area.boundary, zone.boundary)) {
            return { status: 409, code: 'ZONE_OVERLAP', message: `This area overlaps the active zone “${zone.name}”. Adjust the boundary.` };
          }
        }
      }
      const values = {
        name, description: description.trim(), boundary: area.boundary, delivery_fee_cents, minimum_order_amount_cents,
        is_free_delivery_enabled: body.is_free_delivery_enabled, free_delivery_minimum_cents, currency: city.currency, is_active: body.is_active, updated_by: req.admin._id,
      };
      let zone;
      if (before) {
        await DeliveryZone.updateOne({ _id: before._id }, { $set: values }, { session, runValidators: true });
        zone = { ...before, ...values };
      } else {
        const counter = await counters.findOneAndUpdate({ _id: 'delivery_zone' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        const [created] = await DeliveryZone.create([{ ...values, ...regional_fields(city), city_id: city._id, unique_id: 'DLZ-' + counter.sequence, created_by: req.admin._id }], { session });
        zone = created.toObject();
      }
      const addresses_updated = await refresh_address_zones(zone, session);

      const audit = { admin_id: req.admin._id, admin_name: req.admin.name, target_type: 'delivery_zone', target_id: zone._id, request_id: req.id, ...regional_fields(city) };
      const states = [];
      for (const row of [before, zone]) {
        if (!row) {
          states.push(null);
          continue;
        }
        const state = { unique_id: row.unique_id, city_id: row.city_id, name: row.name, description: row.description, currency: row.currency, is_active: row.is_active };
        for (const field of pricing_fields) state[field] = row[field];
        states.push(state);
      }
      const logs = [];
      if (!before) logs.push({ ...audit, action: 'delivery_zone_created', after: { ...states[1], boundary: zone.boundary, addresses_updated } });
      else {
        logs.push({ ...audit, action: 'delivery_zone_updated', before: states[0], after: states[1] });
        if (pricing_fields.some((field) => before[field] !== zone[field])) {
          const fees = [{}, {}];
          for (const field of pricing_fields) {
            fees[0][field] = before[field];
            fees[1][field] = zone[field];
          }
          logs.push({ ...audit, action: 'delivery_fee_changed', before: fees[0], after: fees[1] });
        }
        if (JSON.stringify(before.boundary.coordinates) !== JSON.stringify(zone.boundary.coordinates)) {
          logs.push({ ...audit, action: 'delivery_coverage_changed', before: { boundary: before.boundary }, after: { boundary: zone.boundary, addresses_updated } });
        }
        if (before.is_active !== zone.is_active) {
          logs.push({ ...audit, action: 'delivery_zone_status_changed', before: { is_active: before.is_active }, after: { is_active: zone.is_active, addresses_updated } });
        }
      }
      await ActivityLog.insertMany(logs, { session });
      return { id: zone._id, unique_id: zone.unique_id, addresses_updated };
    });
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.name) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'A delivery zone in this city already uses that name.', fields: { name: 'Already in use.' } } });
  } finally {
    await session.endSession();
  }
  if (result.fields) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: result.fields } });
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data: result });
}

export async function update_delivery_zone_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  if (!mongoose.isObjectIdOrHexString(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid delivery zone and status.' } });
  }
  const is_active = value === 'true';
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const zone = await DeliveryZone.findById(id).session(session).lean();
      if (!zone) return { status: 404, code: 'NOT_FOUND', message: 'Delivery zone not found.' };
      if (zone.is_active === is_active) return { status: 409, code: 'ZONE_CHANGED', message: 'The delivery zone already has this status.' };
      await City.updateOne({ _id: zone.city_id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (is_active) {
        const others = await DeliveryZone.find({ city_id: zone.city_id, is_active: true }).select('name boundary').session(session).lean();
        for (const other of others) {
          if (boundaries_overlap(zone.boundary, other.boundary)) {
            return { status: 409, code: 'ZONE_OVERLAP', message: `This area overlaps the active zone “${other.name}”. Edit the boundary before activating it.` };
          }
        }
      }
      await DeliveryZone.updateOne({ _id: id }, { $set: { is_active, updated_by: req.admin._id } }, { session });
      const addresses_updated = await refresh_address_zones(zone, session);
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'delivery_zone_status_changed', target_type: 'delivery_zone', target_id: id,
        before: { is_active: zone.is_active }, after: { is_active, addresses_updated }, request_id: req.id, ...regional_fields(zone),
      }], { session });
      return { id, is_active, addresses_updated };
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  return res.json({ success: true, data: result });
}

export async function delivery_zone_by_location(req, res) {
  const { city_id, subtotal } = req.body ?? {};
  const latitude = parse_coordinate(req.body?.latitude, 90);
  const longitude = parse_coordinate(req.body?.longitude, 180);
  const fields = {};
  if (latitude === null) fields.latitude = 'Enter a latitude from -90 to 90.';
  if (longitude === null) fields.longitude = 'Enter a longitude from -180 to 180.';
  let subtotal_cents = null;
  if (subtotal !== undefined && subtotal !== '') {
    subtotal_cents = parse_scaled_decimal(subtotal, 100);
    if (subtotal_cents === null) fields.subtotal = 'Enter an amount of 0 or more with at most 2 decimals.';
  }
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: Object.values(fields)[0], fields } });
  let city = null;
  if (mongoose.isObjectIdOrHexString(city_id)) city = await City.findById(city_id).select('_id').lean();
  if (!city) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'City not found.' } });
  const zone = await find_delivery_zone({ city_id: city._id, longitude, latitude });
  if (!zone) {
    return res.json({ success: true, data: { is_delivery_available: false, delivery_zone: null, message: 'Delivery is currently unavailable at this location.' } });
  }
  const data = { is_delivery_available: true, delivery_zone: { id: zone._id, unique_id: zone.unique_id, name: zone.name, currency: zone.currency } };
  for (const field of pricing_fields) data.delivery_zone[field] = zone[field];
  if (subtotal_cents !== null) data.delivery_price = { subtotal_cents, ...calculate_delivery_fee(zone, subtotal_cents) };
  return res.json({ success: true, data });
}

export async function city_delivery_zones(req, res) {
  const city_id = req.body?.city_id;
  let city = null;
  if (mongoose.isObjectIdOrHexString(city_id)) city = await City.findById(city_id).select('name_en currency center_location').lean();
  if (!city) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'City not found.' } });
  const zones = await DeliveryZone.find({ city_id: city._id, is_active: true }).select('unique_id name boundary').sort({ created_at: 1, _id: 1 }).lean();
  return res.json({ success: true, data: { name: city.name_en, currency: city.currency, center: city.center_location?.coordinates ?? null, zones } });
}
