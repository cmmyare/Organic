import mongoose from 'mongoose';
import { Category } from '../../shared/models/category.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { name_en: 'English name', name_so: 'Somali name' };
const category_fields = 'name_en name_so description sort_order is_active';

export async function list_category(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';

  const [categories, total] = await Promise.all([
    Category.find(filter).select(`${category_fields} created_at`).sort({ sort_order: 1, name_en: 1 })
      .skip((page - 1) * page_size).limit(page_size).lean(),
    Category.countDocuments(filter),
  ]);
  return res.render('category/category_list', {
    title: 'Category List', categories, search_fields, filters: { q, search_by, status }, page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export function add_category(req, res) {
  return res.render('category/add_category', { title: 'Add Category', active_url: '/category_list', target: null });
}

export async function edit_category(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await Category.findById(id).select(category_fields).lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Category not found.' });
  return res.render('category/add_category', { title: 'Edit Category', active_url: '/category_list', target });
}

export async function save_category_details(req, res) {
  const body = req.body || {};
  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    description: String(body.description || '').trim().slice(0, 500) || null,
    sort_order: Number(body.sort_order || 0),
    is_active: body.is_active === undefined ? true : body.is_active === true || body.is_active === 'true' || body.is_active === '1',
  };
  values.name_en_normalized = values.name_en.normalize('NFKC').toLowerCase();
  values.name_so_normalized = values.name_so.normalize('NFKC').toLowerCase();

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!Number.isInteger(values.sort_order) || values.sort_order < 0 || values.sort_order > 9999) fields.sort_order = 'Use a whole number from 0 to 9999.';
  if (values.name_en && await Category.exists({ name_en_normalized: values.name_en_normalized })) fields.name_en = 'A category with this English name already exists.';
  if (values.name_so && await Category.exists({ name_so_normalized: values.name_so_normalized })) fields.name_so = 'A category with this Somali name already exists.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  let category;
  try {
    category = await Category.create(values);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'A category with this name already exists.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'category_created', target_type: 'category', target_id: category._id,
    before: null, after: values, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(category._id) } });
}

export async function update_category_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Category.findById(id).select(category_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Category not found.' }, request_id: req.id });

  const values = {
    name_en: String(body.name_en || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    name_so: String(body.name_so || '').trim().replace(/\s+/g, ' ').slice(0, 100),
    description: String(body.description || '').trim().slice(0, 500) || null,
    sort_order: Number(body.sort_order || 0),
  };
  values.name_en_normalized = values.name_en.normalize('NFKC').toLowerCase();
  values.name_so_normalized = values.name_so.normalize('NFKC').toLowerCase();

  const fields = {};
  if (!values.name_en) fields.name_en = 'Enter the English name.';
  if (!values.name_so) fields.name_so = 'Enter the Somali name.';
  if (!Number.isInteger(values.sort_order) || values.sort_order < 0 || values.sort_order > 9999) fields.sort_order = 'Use a whole number from 0 to 9999.';
  if (values.name_en && await Category.exists({ name_en_normalized: values.name_en_normalized, _id: { $ne: before._id } })) fields.name_en = 'A category with this English name already exists.';
  if (values.name_so && await Category.exists({ name_so_normalized: values.name_so_normalized, _id: { $ne: before._id } })) fields.name_so = 'A category with this Somali name already exists.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  try {
    await Category.updateOne({ _id: before._id }, { $set: values });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'A category with this name already exists.' }, request_id: req.id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'category_updated', target_type: 'category', target_id: before._id,
    before, after: values, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_category_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  const before = mongoose.isValidObjectId(id) ? await Category.findById(id).select('is_active').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Category not found.' }, request_id: req.id });
  if (value !== 'true' && value !== 'false') {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { is_active: 'Choose active or inactive.' } }, request_id: req.id });
  }

  const is_active = value === 'true';
  await Category.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'category_status_changed', target_type: 'category', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, is_active } });
}
