import mongoose from 'mongoose';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { City } from '../../shared/models/city.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { name: 'Name', code: 'Code' };
const zone_fields = 'country_id region_id warehouse_id name code storage_type_id storage_type description is_active';

export async function list_storage_zone(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q ?? '').trim().slice(0, 100);
  let search_by = '';
  if (Object.hasOwn(search_fields, input.search_by)) search_by = input.search_by;
  let status = '';
  if (['0', '1'].includes(input.status)) status = input.status;
  let warehouse_id = '';
  if (mongoose.isValidObjectId(input.warehouse_id)) warehouse_id = input.warehouse_id;
  let storage_type_id = '';
  if (mongoose.isValidObjectId(input.storage_type_id)) storage_type_id = input.storage_type_id;
  let page = Number.parseInt(input.page, 10);
  if (!(page >= 1)) page = 1;

  const filter = {};
  const location = geography_filter(input, filter);
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?$^{}()|[\]\\]/g, '\\$&'), 'i');
    if (search_by) filter[search_by] = pattern;
    else filter.$or = [{ name: pattern }, { code: pattern }];
  }
  if (status) filter.is_active = status === '1';
  if (warehouse_id) filter.warehouse_id = warehouse_id;
  if (storage_type_id) filter.storage_type_id = storage_type_id;

  const city_id = mongoose.isObjectIdOrHexString(input.city_id) ? input.city_id : '';
  let city_filter = {};
  if (city_id) {
    const warehouse_ids = await Warehouse.distinct('_id', { city_id, ...(warehouse_id ? { _id: warehouse_id } : {}) });
    filter.warehouse_id = { $in: warehouse_ids };
    city_filter = { _id: city_id };
  } else if (warehouse_id) {
    const warehouse = await Warehouse.findById(warehouse_id).select('city_id').lean();
    city_filter = { _id: warehouse?.city_id ?? null };
  }
  const [zones, total, warehouses, cities, city_options] = await Promise.all([
    StorageZone.find(filter).select(zone_fields + ' created_at').populate('warehouse_id', 'name code is_active').sort({ warehouse_id: 1, code: 1 })
      .skip((page - 1) * page_size).limit(page_size).lean(),
    StorageZone.countDocuments(filter),
    Warehouse.find({}).select('name code city_id country_id region_id').sort({ name: 1 }).lean(),
    City.find(city_filter).select('storage_types').sort({ name_en: 1 }).lean(),
    City.find().select('name_en country_id region_id').sort('name_en').lean(),
  ]);
  const storage_types = new Map();
  for (const city of cities) {
    for (const type of city.storage_types ?? []) {
      if (type._id) storage_types.set(String(type._id), type);
    }
  }
  return res.render('storage_zone/storage_zone_list', {
    title: 'Storage Zone List', zones, warehouses, city_options, storage_types, search_fields, filters: { q, search_by, status, warehouse_id, city_id, storage_type_id, ...location }, geography: await geography_options(),
    page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_storage_zone(req, res) {
  const city_ids = await City.distinct('_id', { is_active: true });
  const warehouses = await Warehouse.find({ is_active: true, city_id: { $in: city_ids } }).select('name code').sort({ name: 1 }).lean();
  return res.render('storage_zone/add_storage_zone', { title: 'Add Storage Zone', active_url: '/storage_zone_list', target: null, warehouses, storage_types: [] });
}

export async function edit_storage_zone(req, res) {
  const id = req.body?.id;
  let target;
  if (mongoose.isValidObjectId(id)) target = await StorageZone.findById(id).select(zone_fields).lean();
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Storage zone not found.' });
  const city_ids = await City.distinct('_id', { is_active: true });
  const warehouses = await Warehouse.find({ $or: [{ is_active: true, city_id: { $in: city_ids } }, { _id: target.warehouse_id }] })
    .select('name code is_active city_id').sort({ name: 1 }).lean();
  const storage_types = [];
  const current_id = String(target.storage_type_id);
  let current_found = false;
  for (const warehouse of warehouses) {
    if (String(warehouse._id) !== String(target.warehouse_id)) continue;
    const city = await City.findById(warehouse.city_id).select('storage_types').lean();
    for (const type of city?.storage_types ?? []) {
      if (!type._id) continue;
      if (String(type._id) === current_id) {
        current_found = true;
        storage_types.push(type);
      } else if (type.is_active) {
        storage_types.push(type);
      }
    }
    break;
  }
  if (!current_found) {
    if (target.storage_type_id) storage_types.unshift({ _id: target.storage_type_id, name: 'Unknown storage type', is_active: false });
    else if (target.storage_type) storage_types.unshift({ _id: target.storage_type, name: target.storage_type, legacy: true });
  }
  return res.render('storage_zone/add_storage_zone', { title: 'Edit Storage Zone', active_url: '/storage_zone_list', target, warehouses, storage_types });
}

export async function storage_types_for_warehouse(req, res) {
  const id = req.query.warehouse_id;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, error: { message: 'Choose an active warehouse.' } });
  }
  const warehouse = await Warehouse.findOne({ _id: id, is_active: true }).select('city_id').lean();
  if (!warehouse?.city_id) return res.status(404).json({ success: false, error: { message: 'This warehouse needs an active city.' } });
  const city = await City.findOne({ _id: warehouse.city_id, is_active: true }).select('storage_types').lean();
  if (!city) return res.status(404).json({ success: false, error: { message: 'This warehouse needs an active city.' } });
  const storage_types = [];
  for (const type of city.storage_types ?? []) {
    if (type._id && type.is_active) storage_types.push({ _id: type._id, name: type.name });
  }
  return res.json({ success: true, data: { storage_types } });
}

export async function save_storage_zone_details(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_storage_zone_details';
  const values = {
    warehouse_id: String(body.warehouse_id ?? ''),
    name: String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 100),
    description: String(body.description ?? '').trim().slice(0, 500),
  };
  if (!values.description) values.description = null;
  if (!editing) {
    values.is_active = true;
    if (body.is_active !== undefined) values.is_active = [true, 'true', '1'].includes(body.is_active);
  }

  const fields = {};
  if (!values.name) fields.name = 'Enter the zone name.';
  if (!mongoose.isValidObjectId(values.warehouse_id)) fields.warehouse_id = 'Choose a warehouse.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      if (editing) {
        if (mongoose.isValidObjectId(body.id)) before = await StorageZone.findById(body.id).select(zone_fields).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Storage zone not found.' };
        if (String(before.warehouse_id) !== values.warehouse_id && await InventoryBatch.exists({ storage_zone_id: before._id }).session(session)) {
          return { status: 409, field: 'warehouse_id', message: 'A storage zone with inventory history cannot move to another warehouse.' };
        }
      }
      const warehouse = await Warehouse.findById(values.warehouse_id).select('city_id is_active country_id region_id').session(session).lean();
      if (!warehouse) return { status: 400, field: 'warehouse_id', message: 'Choose a warehouse.' };
      if (!warehouse.is_active) return { status: 400, field: 'warehouse_id', message: 'This warehouse is inactive. Choose an active warehouse.' };
      const city = await City.findOne({ _id: warehouse.city_id, is_active: true, ...regional_fields(warehouse) }).select('_id').session(session).lean();
      if (!city) return { status: 400, field: 'warehouse_id', message: 'This warehouse needs an active city.' };

      const requested_type = String(body.storage_type_id ?? '');
      const current_type = String(before?.storage_type_id ?? before?.storage_type ?? '');
      const same_assignment = before && current_type && requested_type === current_type && String(before.warehouse_id) === String(warehouse._id);
      if (!warehouse.region_id && !before) return { status: 400, field: 'warehouse_id', message: 'Choose a warehouse with a region.' };
      const changes = { ...values, ...regional_fields(warehouse) };
      if (!same_assignment) {
        const invalid_type = { status: 400, field: 'storage_type_id', message: 'Choose an active storage type from this warehouse’s city.' };
        if (!mongoose.isValidObjectId(requested_type)) return invalid_type;
        const locked_city = await City.updateOne({ _id: city._id, is_active: true,
          storage_types: { $elemMatch: { _id: requested_type, is_active: true } } }, { $inc: { __v: 1 } }, { session, timestamps: false });
        if (!locked_city.matchedCount) return invalid_type;
        await Warehouse.updateOne({ _id: warehouse._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
        changes.storage_type_id = requested_type;
      }

      let id;
      let action;
      if (before) {
        id = before._id;
        action = 'storage_zone_updated';
        const update = { $set: changes };
        if (changes.storage_type_id) update.$unset = { storage_type: 1 };
        await StorageZone.updateOne({ _id: id }, update, { session, strict: false });
        changes.code = before.code;
      } else {
        const counters = mongoose.connection.db.collection('counters');
        do {
          const counter = await counters.findOneAndUpdate({ _id: 'storage_zone' }, { $inc: { sequence: 1 } }, { upsert: true, returnDocument: 'after', session });
          changes.code = 'STR-' + counter.sequence;
        } while (await StorageZone.exists({ code: changes.code }).session(session));
        const [zone] = await StorageZone.create([changes], { session });
        id = zone._id;
        action = 'storage_zone_created';
      }
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action, target_type: 'storage_zone', target_id: id,
        before, after: changes, request_id: req.id, ...regional_fields(before?.region_id && String(before.region_id) !== String(changes.region_id) ? null : changes),
      }], { session });
      return { id, code: changes.code };
    });
  } finally {
    await session.endSession();
  }
  if (result.status) {
    const error = { code: result.code ?? 'VALIDATION_ERROR', message: result.message };
    if (result.field) error.fields = { [result.field]: result.message };
    return res.status(result.status).json({ success: false, error, request_id: req.id });
  }
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data: result });
}

export async function update_storage_zone_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  let before;
  if (mongoose.isValidObjectId(id)) before = await StorageZone.findById(id).select('is_active warehouse_id country_id region_id').lean();
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Storage zone not found.' }, request_id: req.id });
  if (!['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  if (is_active) {
    const warehouse = await Warehouse.findOne({ _id: before.warehouse_id, is_active: true }).select('city_id').lean();
    if (!warehouse) return res.status(409).json({ success: false, error: { code: 'WAREHOUSE_INACTIVE', message: 'Activate the warehouse before activating this zone.' }, request_id: req.id });
    if (!await City.exists({ _id: warehouse.city_id, is_active: true })) {
      return res.status(409).json({ success: false, error: { code: 'CITY_INACTIVE', message: 'The warehouse needs an active city before activating this zone.' }, request_id: req.id });
    }
  }
  await StorageZone.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'storage_zone_status_changed', target_type: 'storage_zone', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
  });
  return res.json({ success: true, data: { id, is_active } });
}
