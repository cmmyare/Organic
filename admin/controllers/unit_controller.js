import mongoose from 'mongoose';
import { Unit } from '../../shared/models/unit.js';
import { Product } from '../../shared/models/product.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { code: 'Code', name_en: 'English name', name_so: 'Somali name' };
const unit_fields = 'name_en name_so code unit_type allow_decimal base_unit conversion_factor is_active';
const code_pattern = /^[A-Z][A-Z0-9_]{0,9}$/;

export async function list_unit(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const unit_type = ['COUNT', 'WEIGHT'].includes(String(input.unit_type)) ? String(input.unit_type) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (unit_type) filter.unit_type = unit_type;

  const [units, total] = await Promise.all([
    Unit.find(filter).select(`${unit_fields} created_at`).sort({ code: 1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    Unit.countDocuments(filter),
  ]);
  return res.render('unit/unit_list', {
    title: 'Unit List', units, search_fields, filters: { q, search_by, status, unit_type }, page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export function add_unit(req, res) {
  return res.render('unit/add_unit', { title: 'Add Unit', active_url: '/unit_list', target: null, in_use: false });
}

export async function edit_unit(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await Unit.findById(id).select(unit_fields).lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Unit not found.' });
  const in_use = Boolean(await Product.exists({ selling_unit_id: target._id }));
  return res.render('unit/add_unit', { title: 'Edit Unit', active_url: '/unit_list', target, in_use });
}

export async function save_unit_details(req, res) {
  const body = req.body || {};
  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 50),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 50),
    code: String(body.code || '').trim().toUpperCase(),
    unit_type: String(body.unit_type || ''),
    allow_decimal: body.allow_decimal === true || body.allow_decimal === 'true' || body.allow_decimal === '1',
    base_unit: String(body.base_unit || ''),
    conversion_factor: Number(body.conversion_factor),
    is_active: body.is_active === undefined ? true : body.is_active === true || body.is_active === 'true' || body.is_active === '1',
  };

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!code_pattern.test(values.code)) fields.code = 'Use 1-10 capital letters, digits or _, starting with a letter.';
  else if (await Unit.exists({ code: values.code })) fields.code = 'Another unit already uses this code.';
  if (values.unit_type !== 'COUNT' && values.unit_type !== 'WEIGHT') fields.unit_type = 'Choose COUNT or WEIGHT.';
  if (values.unit_type === 'COUNT' && values.base_unit !== 'piece') fields.base_unit = 'A COUNT unit uses the piece base unit.';
  if (values.unit_type === 'WEIGHT' && values.base_unit !== 'gram') fields.base_unit = 'A WEIGHT unit uses the gram base unit.';
  if (values.unit_type === 'COUNT' && values.allow_decimal) fields.allow_decimal = 'A COUNT unit cannot allow decimals.';
  if (!Number.isSafeInteger(values.conversion_factor) || values.conversion_factor < 1 || values.conversion_factor > 1_000_000) {
    fields.conversion_factor = 'Use a whole number of base units from 1 to 1,000,000.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  let unit;
  try {
    unit = await Unit.create(values);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another unit already uses this code.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'unit_created', target_type: 'unit', target_id: unit._id,
    before: null, after: values, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(unit._id) } });
}

export async function update_unit_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Unit.findById(id).select(unit_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Unit not found.' }, request_id: req.id });

  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 50),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 50),
    code: String(body.code || '').trim().toUpperCase(),
    unit_type: String(body.unit_type || ''),
    allow_decimal: body.allow_decimal === true || body.allow_decimal === 'true' || body.allow_decimal === '1',
    base_unit: String(body.base_unit || ''),
    conversion_factor: Number(body.conversion_factor),
  };

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!code_pattern.test(values.code)) fields.code = 'Use 1-10 capital letters, digits or _, starting with a letter.';
  else if (await Unit.exists({ code: values.code, _id: { $ne: before._id } })) fields.code = 'Another unit already uses this code.';
  if (values.unit_type !== 'COUNT' && values.unit_type !== 'WEIGHT') fields.unit_type = 'Choose COUNT or WEIGHT.';
  if (values.unit_type === 'COUNT' && values.base_unit !== 'piece') fields.base_unit = 'A COUNT unit uses the piece base unit.';
  if (values.unit_type === 'WEIGHT' && values.base_unit !== 'gram') fields.base_unit = 'A WEIGHT unit uses the gram base unit.';
  if (values.unit_type === 'COUNT' && values.allow_decimal) fields.allow_decimal = 'A COUNT unit cannot allow decimals.';
  if (!Number.isSafeInteger(values.conversion_factor) || values.conversion_factor < 1 || values.conversion_factor > 1_000_000) {
    fields.conversion_factor = 'Use a whole number of base units from 1 to 1,000,000.';
  }
  const changed = ['unit_type', 'base_unit', 'conversion_factor', 'allow_decimal'].filter((name) => values[name] !== before[name]);
  if (changed.length && await Product.exists({ selling_unit_id: before._id })) {
    for (const name of changed) fields[name] = 'This unit is used by products; this value cannot change.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  try {
    await Unit.updateOne({ _id: before._id }, { $set: values });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another unit already uses this code.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'unit_updated', target_type: 'unit', target_id: before._id,
    before, after: values, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_unit_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  const before = mongoose.isValidObjectId(id) ? await Unit.findById(id).select('is_active').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Unit not found.' }, request_id: req.id });
  if (value !== 'true' && value !== 'false') {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  await Unit.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'unit_status_changed', target_type: 'unit', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, is_active } });
}
