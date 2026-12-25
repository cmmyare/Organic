import mongoose from 'mongoose';
import { City } from '../../shared/models/city.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { charge_methods, charge_operations, valid_code } from '../../shared/constants/procurement.js';
import { parse_scaled_decimal } from '../../shared/services/procurement.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';
import { InventoryOperation } from '../../shared/models/inventory_operation.js';
import { Customer } from '../../shared/models/customer.js';
import { parse_coordinate } from '../../shared/utils/geo.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { name_en: 'English name', name_so: 'Somali name', code: 'Code', unique_id: 'ID' };
const city_fields = 'unique_id name_en name_so code currency timezone is_active procurement_revision procurement_settings storage_types customer_types center_location adjustment_reasons wastage_reasons expiry_warning_days require_adjustment_notes require_wastage_notes created_by updated_by created_at updated_at __v country_id region_id';

export async function list_city(req, res) {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, req.query.search_by) ? req.query.search_by : '';
  const status = ['0', '1'].includes(req.query.status) ? req.query.status : '';
  const currency = req.query.currency === 'USD' ? 'USD' : '';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const filter = {};
  const location = geography_filter(req.query, filter);
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (currency) filter.currency = currency;
  const [cities, total, geography] = await Promise.all([
    City.find(filter).select('unique_id name_en name_so code currency is_active created_at country_id region_id')
      .sort({ name_en: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean(),
    City.countDocuments(filter),
    geography_options(),
  ]);
  return res.render('city/city_list', { title: 'Cities', cities, geography, search_fields, filters: { q, search_by, status, currency, ...location }, page, total, pages: Math.max(1, Math.ceil(total / 20)) });
}

export async function city_form(req, res) {
  const editing = req.path !== '/add_city';
  const details = req.path === '/city_details';
  const id = String(req.body?.id ?? '');
  const city = editing && mongoose.isValidObjectId(id) ? await City.findById(id).lean() : null;
  if (editing && !city) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'City not found.' });
  const title = details ? `City Details — ${city.name_en}` : city ? `Edit City — ${city.name_en}` : 'Add City';
  let storage_types = [];
  if (Array.isArray(city?.storage_types)) storage_types = city.storage_types;
  const geography = await geography_options(!editing && req.admin.can_view_all_regions);
  return res.render('city/city_form', { title, active_url: '/city_list', city, details, charge_methods, charge_operations, storage_types, geography });
}

export async function save_city(req, res) {
  const body = req.body || {};
  const editing = req.path === '/update_city_details';
  const id = String(body.id || '');
  const before = editing && mongoose.isValidObjectId(id) ? await City.findById(id).select(city_fields).lean() : null;
  if (editing && !before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'City not found.' } });
  const name_en = String(body.name_en || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  const name_so = String(body.name_so || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  const code = String(body.code || '').trim().toUpperCase();
  const timezone = String(body.timezone || '').trim();
  const fields = {};
  let location = regional_fields(before);
  if (!before) {
    location = regional_fields(req.admin);
    if (req.admin.can_view_all_regions) location = regional_fields(body);
  }
  for (const field of ['country_id', 'region_id']) {
    if (!before && !mongoose.isObjectIdOrHexString(location[field])) fields[field] = 'Choose a valid country and region.';
    if (body[field] && String(body[field]) !== String(location[field])) fields[field] = 'The selected city geography cannot be changed here.';
  }
  if (!name_en || name_en.length > 100) fields.name_en = 'Enter an English name of up to 100 characters.';
  if (!name_so || name_so.length > 100) fields.name_so = 'Enter a Somali name of up to 100 characters.';
  if (!/^[A-Z][A-Z0-9_-]{1,19}$/.test(code)) fields.code = 'Use 2–20 capital letters, digits, - or _.';
  try {
    if (!timezone || /^[+-]/.test(timezone)) throw new RangeError('Invalid timezone');
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    fields.timezone = 'Enter a valid time zone identifier.';
  }
  if (body.is_active !== true && body.is_active !== false) fields.is_active = 'Choose an active status.';
  if (before && body.revision !== before.procurement_revision) {
    return res.status(409).json({ success: false, error: { code: 'CITY_CHANGED', message: 'This city changed. Reload it before saving.' } });
  }

  const previous_ids = new Set((before?.procurement_settings || []).map((row) => String(row._id)));
  const seen_ids = new Set();
  const seen_codes = new Set();
  const procurement_settings = [];
  if (!Array.isArray(body.charges) || body.charges.length > 40) fields.charges = 'Provide up to 40 charge definitions.';
  else for (const [index, row] of body.charges.entries()) {
    const name = String(row?.name || '').trim();
    const charge_code = String(row?.code || '').trim().toUpperCase();
    const charge_id = String(row?._id || '');
    const method = Number(row?.calculation_type);
    const value = parse_scaled_decimal(row?.default_value, 100);
    const sort_order = Number(row?.sort_order);
    if (!name || name.length > 100 || !/^[A-Z][A-Z0-9_]{1,29}$/.test(charge_code) || seen_codes.has(charge_code) ||
        (charge_id && (!previous_ids.has(charge_id) || seen_ids.has(charge_id))) ||
        !valid_code(row?.operation, charge_operations) || !valid_code(row?.calculation_type, charge_methods) ||
        value === null || !/^\d{1,6}$/.test(String(row?.sort_order)) ||
        [row?.allow_override, row?.is_required, row?.is_active].some((flag) => typeof flag !== 'boolean')) {
      fields.charges = `Check charge row ${index + 1}. Use a unique code, a valid operation and method, and a nonnegative default.`;
      break;
    }
    seen_codes.add(charge_code);
    if (charge_id) seen_ids.add(charge_id);
    procurement_settings.push({
      _id: charge_id || new mongoose.Types.ObjectId(), name, code: charge_code, operation: Number(row.operation), calculation_type: method,
      default_amount_cents: method === 2 ? 0 : value, default_percentage_bps: method === 2 ? value : 0,
      allow_override: method === 0 || row.allow_override, is_required: row.is_required, is_active: row.is_active, sort_order,
    });
  }
  if (!fields.charges && seen_ids.size !== previous_ids.size) fields.charges = 'Deactivate existing charges to remove them from new purchases.';

  const previous_types = before?.storage_types ?? [];
  const storage_types = [];
  const existing = new Map();
  if (body.storage_types !== undefined) {
    for (const type of previous_types) {
      if (!type._id) return res.status(409).json({ success: false, error: { code: 'LEGACY_STORAGE_TYPES', message: 'Migrate this city’s existing storage types before editing them.' } });
      existing.set(String(type._id), type._id);
    }
    const names = new Set();
    if (!Array.isArray(body.storage_types)) fields.storage_types = 'Enter valid storage types.';
    else {
      for (const row of body.storage_types) {
        if (!(typeof row?.name === 'string' && typeof row.is_active === 'boolean')) {
          fields.storage_types = 'Enter a name and active status for every storage type.';
          break;
        }
        const name = row.name.trim();
        if (!(name.length > 0 && name.length <= 100)) {
          fields.storage_types = 'Storage type names must be 1–100 characters.';
          break;
        }
        const name_key = name.normalize('NFKC').toLowerCase();
        if (names.has(name_key)) {
          fields.storage_types = 'Storage type names must be unique within a city.';
          break;
        }
        names.add(name_key);
        let _id = new mongoose.Types.ObjectId();
        if (row._id) {
          _id = existing.get(row._id);
          if (!_id) {
            fields.storage_types = 'A storage type is invalid or was included more than once.';
            break;
          }
          existing.delete(row._id);
        }
        storage_types.push({ _id, name, is_active: row.is_active });
      }
    }
  }
  const previous_customer_types = before?.customer_types ?? [];
  const customer_types = [];
  const removed_customer_types = new Map();
  const reclassified_types = [];
  if (body.customer_types !== undefined) {
    for (const type of previous_customer_types) removed_customer_types.set(String(type._id), type);
    const names = new Set();
    if (!Array.isArray(body.customer_types) || body.customer_types.length > 50) fields.customer_types = 'Enter up to 50 customer types.';
    else {
      for (const row of body.customer_types) {
        if (!(typeof row?.name === 'string' && typeof row.is_active === 'boolean' && ['PERSONAL', 'BUSINESS'].includes(row.account_classification))) {
          fields.customer_types = 'Enter a name, account classification and active status for every customer type.';
          break;
        }
        const name = row.name.normalize('NFKC').trim().replace(/\s+/g, ' ');
        if (!name || name.length > 100) {
          fields.customer_types = 'Customer type names must be 1–100 characters.';
          break;
        }
        if (names.has(name.toLowerCase())) {
          fields.customer_types = 'Customer type names must be unique within a city.';
          break;
        }
        names.add(name.toLowerCase());
        let _id = new mongoose.Types.ObjectId();
        if (row._id) {
          const previous = removed_customer_types.get(row._id);
          if (!previous) {
            fields.customer_types = 'A customer type is invalid or was included more than once.';
            break;
          }
          _id = previous._id;
          removed_customer_types.delete(row._id);
          if (previous.account_classification !== row.account_classification) reclassified_types.push(_id);
        }
        customer_types.push({ _id, name, account_classification: row.account_classification, is_active: row.is_active });
      }
    }
  }
  let center_location;
  if (body.center_latitude !== undefined || body.center_longitude !== undefined) {
    const latitude_text = String(body.center_latitude ?? '').trim();
    const longitude_text = String(body.center_longitude ?? '').trim();
    center_location = null;
    if (latitude_text || longitude_text) {
      const latitude = parse_coordinate(latitude_text, 90);
      const longitude = parse_coordinate(longitude_text, 180);
      if (latitude === null) fields.center_latitude = 'Enter a latitude from -90 to 90, or clear both map center fields.';
      if (longitude === null) fields.center_longitude = 'Enter a longitude from -180 to 180, or clear both map center fields.';
      center_location = { type: 'Point', coordinates: [longitude, latitude] };
    }
  }
  const inventory_settings = {};
  const removed_reasons = [];
  for (const field of ['adjustment_reasons', 'wastage_reasons']) {
    if (body[field] === undefined) continue;
    if (!Array.isArray(body[field])) {
      fields[field] = 'Enter valid inventory reasons.';
      continue;
    }
    const remaining = new Map();
    for (const reason of before?.[field] ?? []) remaining.set(String(reason._id), reason._id);
    const names = new Set();
    inventory_settings[field] = [];
    for (const row of body[field]) {
      const name = typeof row?.name === 'string' && row.name.normalize('NFKC').trim();
      if (!name || name.length > 100 || typeof row.is_active !== 'boolean' || names.has(name.toLowerCase())) {
        fields[field] = 'Use unique reason names of 1–100 characters and choose an active status.';
        break;
      }
      let _id = new mongoose.Types.ObjectId();
      if (row._id !== undefined) {
        _id = remaining.get(row._id);
        if (!_id) {
          fields[field] = 'A reason is invalid or was included more than once.';
          break;
        }
        remaining.delete(row._id);
      }
      names.add(name.toLowerCase());
      inventory_settings[field].push({ _id, name, is_active: row.is_active });
    }
    removed_reasons.push(...remaining.values());
  }
  for (const field of ['require_adjustment_notes', 'require_wastage_notes']) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== 'boolean') fields[field] = 'Choose whether notes are required.';
    else inventory_settings[field] = body[field];
  }
  if (body.expiry_warning_days !== undefined) {
    if (!(Number.isSafeInteger(body.expiry_warning_days) && body.expiry_warning_days >= 0)) {
      fields.expiry_warning_days = 'Enter a whole number of days, using 0 to turn off advance warnings.';
    } else inventory_settings.expiry_warning_days = body.expiry_warning_days;
  }
  if (Object.keys(fields).length) {
    let message = 'Check the highlighted fields.';
    if (fields.charges) message = fields.charges;
    if (fields.storage_types) message = fields.storage_types;
    if (fields.customer_types) message = fields.customer_types;
    if (fields.adjustment_reasons) message = fields.adjustment_reasons;
    if (fields.wastage_reasons) message = fields.wastage_reasons;
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, fields } });
  }

  const values = {
    name_en, name_so, code,
    currency: before?.currency ?? 'USD', timezone, is_active: body.is_active, procurement_settings, updated_by: req.admin._id, ...inventory_settings,
  };
  if (body.storage_types !== undefined) values.storage_types = storage_types;
  if (body.customer_types !== undefined) values.customer_types = customer_types;
  if (center_location !== undefined) values.center_location = center_location;
  let city;
  const session = await mongoose.startSession();
  try {
    city = await session.withTransaction(async () => {
      if (existing.size && await StorageZone.exists({ storage_type_id: { $in: [...existing.values()] } }).session(session)) return 'storage';
      if (removed_reasons.length && await InventoryOperation.exists({ city_id: before._id, reason_id: { $in: removed_reasons } }).session(session)) return 'reason';
      if (removed_customer_types.size && await Customer.exists({ customer_type_id: { $in: [...removed_customer_types.keys()] } }).session(session)) return 'customer_type';
      if (reclassified_types.length && await Customer.exists({ customer_type_id: { $in: reclassified_types } }).session(session)) return 'customer_classification';
      if (location.region_id && (values.is_active || !before)) {
        if (!await Country.exists({ _id: location.country_id, is_active: true }).session(session)) return 'geography';
        const region = await Region.updateOne({ _id: location.region_id, country_id: location.country_id, is_active: true },
          { $inc: { __v: 1 } }, { session, timestamps: false });
        if (!region.matchedCount) return 'geography';
      }
      if (before) return City.findOneAndUpdate({ _id: id, procurement_revision: body.revision },
        { $set: values, $inc: { procurement_revision: 1 } }, { session, returnDocument: 'after', runValidators: true }).lean();
      const _id = new mongoose.Types.ObjectId();
      const [created] = await City.create([{ _id, unique_id: 'CITY-' + _id.toString().toUpperCase(), ...values, ...location, created_by: req.admin._id }], { session });
      return created;
    });
    if (city === 'geography') return res.status(400).json({ success: false, error: { code: 'INVALID_REGION', message: 'Choose an active region in the selected country.' } });
    if (city === 'storage') return res.status(409).json({ success: false, error: { code: 'STORAGE_TYPE_IN_USE', message: 'A storage zone uses this type. Disable the type instead.', fields: { storage_types: 'Disable types used by existing zones.' } } });
    if (city === 'customer_type') return res.status(409).json({ success: false, error: { code: 'CUSTOMER_TYPE_IN_USE', message: 'A customer uses this customer type. Disable the type instead.' } });
    if (city === 'customer_classification') return res.status(409).json({ success: false, error: { code: 'CUSTOMER_TYPE_IN_USE', message: 'A customer uses this customer type, so its account classification cannot change. Add a new type instead.' } });
    if (city === 'reason') return res.status(409).json({ success: false, error: { code: 'INVENTORY_REASON_IN_USE', message: 'A confirmed inventory operation uses this reason. Disable the reason instead.' } });
    if (!city) return res.status(409).json({ success: false, error: { code: 'CITY_CHANGED', message: 'This city changed. Reload it before saving.' } });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const field = Object.keys(error.keyPattern || {})[0] || 'code';
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'A city already uses that code or name.', fields: { [field]: 'Already in use.' } } });
  } finally { await session.endSession(); }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: before ? 'city_updated' : 'city_created', target_type: 'city',
    target_id: city._id, before, after: values, request_id: req.id, ...regional_fields(city),
  });
  const previous_charges = new Map((before?.procurement_settings || []).map((row) => [String(row._id), row]));
  const changes = [];
  if (values.storage_types && JSON.stringify(previous_types) !== JSON.stringify(storage_types)) {
    changes.push({ admin_id: req.admin._id, admin_name: req.admin.name, action: 'city_storage_updated', target_type: 'city',
      target_id: city._id, before: previous_types, after: storage_types, request_id: req.id });
  }
  if (values.customer_types && JSON.stringify(previous_customer_types) !== JSON.stringify(customer_types)) {
    changes.push({ admin_id: req.admin._id, admin_name: req.admin.name, action: 'city_customer_types_updated', target_type: 'city',
      target_id: city._id, before: previous_customer_types, after: customer_types, request_id: req.id });
  }
  for (const charge of city.procurement_settings) {
    const old = previous_charges.get(String(charge._id));
    const fields = ['name', 'code', 'operation', 'calculation_type', 'default_amount_cents', 'default_percentage_bps', 'allow_override', 'is_required', 'is_active', 'sort_order'];
    if (!old || fields.some((field) => old[field] !== charge[field])) {
      let action = old ? 'city_charge_updated' : 'city_charge_added';
      if (old?.is_active && !charge.is_active) action = 'city_charge_deactivated';
      if (old && !old.is_active && charge.is_active) action = 'city_charge_activated';
      changes.push({ admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'city', target_id: city._id, before: old || null, after: charge.toObject?.() || charge, request_id: req.id });
    }
  }
  if (before && before.is_active !== city.is_active) {
    changes.push({ admin_id: req.admin._id, admin_name: req.admin.name, action: 'city_status_changed', target_type: 'city', target_id: city._id, before: { is_active: before.is_active }, after: { is_active: city.is_active }, request_id: req.id });
  }
  if (changes.length) await ActivityLog.insertMany(changes.map((change) => ({ ...change, ...regional_fields(city) })));
  return res.status(before ? 200 : 201).json({ success: true, data: { id: city._id } });
}

export async function update_city_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  if (!mongoose.isValidObjectId(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid city and status.' } });
  }
  const is_active = value === 'true';
  const session = await mongoose.startSession();
  let before;
  try {
    before = await session.withTransaction(async () => {
      const city = await City.findOne({ _id: id, is_active: !is_active }).session(session).select('is_active country_id region_id').lean();
      if (!city) return null;
      if (is_active && city.region_id) {
        if (!await Country.exists({ _id: city.country_id, is_active: true }).session(session)) return null;
        const region = await Region.updateOne({ _id: city.region_id, country_id: city.country_id, is_active: true }, { $inc: { __v: 1 } }, { session, timestamps: false });
        if (!region.matchedCount) return null;
      }
      await City.updateOne({ _id: id }, { $set: { is_active, updated_by: req.admin._id }, $inc: { procurement_revision: 1 } }, { session });
      return city;
    });
  } finally { await session.endSession(); }
  if (!before) return res.status(409).json({ success: false, error: { code: 'CITY_CHANGED', message: 'City unavailable or already has this status.' } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'city_status_changed', target_type: 'city',
    target_id: id, before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
  });
  return res.json({ success: true });
}

