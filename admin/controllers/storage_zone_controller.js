import mongoose from 'mongoose';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { name: 'Name', code: 'Code' };
const zone_fields = 'warehouse_id name code storage_type description is_active';
const code_pattern = /^[A-Z0-9][A-Z0-9_-]{1,19}$/;
const storage_types = ['REFRIGERATED', 'AMBIENT', 'RECEIVING', 'QUARANTINE'];

export async function list_storage_zone(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const warehouse_id = mongoose.isValidObjectId(String(input.warehouse_id || '')) ? String(input.warehouse_id) : '';
  const storage_type = storage_types.includes(String(input.storage_type)) ? String(input.storage_type) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (warehouse_id) filter.warehouse_id = warehouse_id;
  if (storage_type) filter.storage_type = storage_type;

  const [zones, total, warehouses] = await Promise.all([
    StorageZone.find(filter).select(`${zone_fields} created_at`).populate('warehouse_id', 'name code is_active').sort({ warehouse_id: 1, code: 1 })
      .skip((page - 1) * page_size).limit(page_size).lean(),
    StorageZone.countDocuments(filter),
    Warehouse.find({}).select('name code').sort({ name: 1 }).lean(),
  ]);
  return res.render('storage_zone/storage_zone_list', {
    title: 'Storage Zone List', zones, warehouses, storage_types, search_fields, filters: { q, search_by, status, warehouse_id, storage_type },
    page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_storage_zone(req, res) {
  const warehouses = await Warehouse.find({ is_active: true }).select('name code').sort({ name: 1 }).lean();
  return res.render('storage_zone/add_storage_zone', { title: 'Add Storage Zone', active_url: '/storage_zone_list', target: null, warehouses, storage_types });
}

export async function edit_storage_zone(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await StorageZone.findById(id).select(zone_fields).lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Storage zone not found.' });
  const warehouses = await Warehouse.find({ $or: [{ is_active: true }, { _id: target.warehouse_id }] }).select('name code is_active').sort({ name: 1 }).lean();
  return res.render('storage_zone/add_storage_zone', { title: 'Edit Storage Zone', active_url: '/storage_zone_list', target, warehouses, storage_types });
}

export async function save_storage_zone_details(req, res) {
  const body = req.body || {};
  const values = {
    warehouse_id: String(body.warehouse_id || ''),
    name: String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    code: String(body.code || '').trim().toUpperCase(),
    storage_type: String(body.storage_type || ''),
    description: String(body.description || '').trim().slice(0, 500) || null,
    is_active: body.is_active === undefined ? true : body.is_active === true || body.is_active === 'true' || body.is_active === '1',
  };

  const fields = {};
  const warehouse = mongoose.isValidObjectId(values.warehouse_id) ? await Warehouse.findById(values.warehouse_id).select('is_active').lean() : null;
  if (!warehouse) fields.warehouse_id = 'Choose a warehouse.';
  else if (values.is_active && !warehouse.is_active) fields.warehouse_id = 'This warehouse is inactive; choose an active warehouse.';
  if (!values.name) fields.name = 'Enter the zone name.';
  if (!code_pattern.test(values.code)) fields.code = 'Use 2-20 capital letters, digits, - or _.';
  else if (warehouse && await StorageZone.exists({ warehouse_id: warehouse._id, code: values.code })) fields.code = 'This warehouse already has a zone with this code.';
  if (!storage_types.includes(values.storage_type)) fields.storage_type = 'Choose a storage type.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  let zone;
  try {
    zone = await StorageZone.create(values);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'This warehouse already has a zone with this code.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'storage_zone_created', target_type: 'storage_zone', target_id: zone._id,
    before: null, after: values, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(zone._id) } });
}

export async function update_storage_zone_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await StorageZone.findById(id).select(zone_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Storage zone not found.' }, request_id: req.id });

  const values = {
    warehouse_id: String(body.warehouse_id || ''),
    name: String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    code: String(body.code || '').trim().toUpperCase(),
    storage_type: String(body.storage_type || ''),
    description: String(body.description || '').trim().slice(0, 500) || null,
  };

  const fields = {};
  const warehouse = mongoose.isValidObjectId(values.warehouse_id) ? await Warehouse.findById(values.warehouse_id).select('is_active').lean() : null;
  if (!warehouse) fields.warehouse_id = 'Choose a warehouse.';
  else if (before.is_active && !warehouse.is_active && String(warehouse._id) !== String(before.warehouse_id)) {
    fields.warehouse_id = 'This warehouse is inactive; choose an active warehouse.';
  }
  if (!values.name) fields.name = 'Enter the zone name.';
  if (!code_pattern.test(values.code)) fields.code = 'Use 2-20 capital letters, digits, - or _.';
  else if (warehouse && await StorageZone.exists({ warehouse_id: warehouse._id, code: values.code, _id: { $ne: before._id } })) {
    fields.code = 'This warehouse already has a zone with this code.';
  }
  if (!storage_types.includes(values.storage_type)) fields.storage_type = 'Choose a storage type.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  try {
    await StorageZone.updateOne({ _id: before._id }, { $set: values });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'This warehouse already has a zone with this code.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'storage_zone_updated', target_type: 'storage_zone', target_id: before._id,
    before, after: values, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_storage_zone_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  const before = mongoose.isValidObjectId(id) ? await StorageZone.findById(id).select('is_active warehouse_id').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Storage zone not found.' }, request_id: req.id });
  if (value !== 'true' && value !== 'false') {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  if (is_active && !await Warehouse.exists({ _id: before.warehouse_id, is_active: true })) {
    return res.status(409).json({ success: false, error: { code: 'WAREHOUSE_INACTIVE', message: 'Activate the warehouse before activating this zone.' }, request_id: req.id });
  }
  await StorageZone.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'storage_zone_status_changed', target_type: 'storage_zone', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, is_active } });
}
