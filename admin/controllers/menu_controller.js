import mongoose from 'mongoose';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const page_size = 20;
const search_fields = { title: 'Title', url: 'URL' };
const url_pattern = /^\/[a-z0-9_\-/]*$/;
const icon_pattern = /^[a-z0-9 _-]*$/;
const menu_fields = 'title type parent_menu url icon sort_order is_hidden status';

export async function list_menu(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const type = ['parent', 'child', 'hidden'].includes(String(input.type)) ? String(input.type) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.status = Number(status);
  if (type === 'hidden') filter.is_hidden = true;
  else if (type) filter.type = type;

  const [menus, total] = await Promise.all([
    Menu.find(filter).select(`${menu_fields} created_at`).populate('parent_menu', 'title').sort({ _id: 1 })
      .skip((page - 1) * page_size).limit(page_size).lean(),
    Menu.countDocuments(filter),
  ]);
  return res.render('menu/menu_list', {
    title: 'Menu List', menus, search_fields, filters: { q, search_by, status, type }, page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_menu(req, res) {
  const parents = await Menu.find({ type: 'parent' }).select('title').sort({ sort_order: 1, title: 1 }).lean();
  return res.render('menu/add_menu', { title: 'Add Menu', active_url: '/menu_list', target: null, parents });
}

export async function edit_menu(req, res) {
  const id = String(req.body.id || '');
  const target = mongoose.isValidObjectId(id) ? await Menu.findById(id).select(menu_fields).lean() : null;
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Menu not found.' });
  const parents = await Menu.find({ type: 'parent', _id: { $ne: target._id } }).select('title').sort({ sort_order: 1, title: 1 }).lean();
  return res.render('menu/add_menu', { title: 'Edit Menu', active_url: '/menu_list', target, parents });
}

export async function save_menu_details(req, res) {
  const body = req.body || {};
  const values = {
    title: String(body.title || '').trim().slice(0, 100),
    type: String(body.type || ''),
    parent_menu: null,
    url: String(body.url || '').trim().toLowerCase() || null,
    icon: String(body.icon || '').trim().toLowerCase() || null,
    sort_order: Number(body.sort_order || 0),
    is_hidden: body.is_hidden === true || body.is_hidden === 'true' || body.is_hidden === '1',
    status: Number(body.status ?? 1),
  };

  const fields = {};
  if (!values.title) fields.title = 'Enter a title.';
  if (values.type !== 'parent' && values.type !== 'child') fields.type = 'Choose parent or child.';
  if (values.status !== 0 && values.status !== 1) fields.status = 'Choose active or inactive.';
  if (!Number.isInteger(values.sort_order) || values.sort_order < 0 || values.sort_order > 9999) fields.sort_order = 'Use a whole number from 0 to 9999.';
  if (values.icon && (values.icon.length > 50 || !icon_pattern.test(values.icon))) fields.icon = 'Use lowercase letters, digits, spaces, - or _.';
  if (values.type === 'child') {
    const parent_id = String(body.parent_menu || '');
    const parent = mongoose.isValidObjectId(parent_id) ? await Menu.findOne({ _id: parent_id, type: 'parent' }).select('_id').lean() : null;
    if (parent) values.parent_menu = parent._id;
    else fields.parent_menu = 'Choose a parent menu.';
    if (!values.url) fields.url = 'A child menu needs a URL.';
  }
  if (values.url) {
    if (values.url.length > 200 || !url_pattern.test(values.url)) fields.url = 'URL must start with / and use a-z, 0-9, -, _ or /.';
    else if (await Menu.exists({ url: values.url })) fields.url = 'Another menu already uses this URL.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const menu = await Menu.create(values);
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'menu_created', target_type: 'menu', target_id: menu._id,
    before: null, after: values, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(menu._id) } });
}

export async function update_menu_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Menu.findById(id).select(menu_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Menu not found.' }, request_id: req.id });

  const values = {
    title: String(body.title || '').trim().slice(0, 100),
    type: String(body.type || ''),
    parent_menu: null,
    url: String(body.url || '').trim().toLowerCase() || null,
    icon: String(body.icon || '').trim().toLowerCase() || null,
    sort_order: Number(body.sort_order || 0),
    is_hidden: body.is_hidden === true || body.is_hidden === 'true' || body.is_hidden === '1',
    status: Number(body.status ?? 1),
  };

  const fields = {};
  if (!values.title) fields.title = 'Enter a title.';
  if (values.type !== 'parent' && values.type !== 'child') fields.type = 'Choose parent or child.';
  if (values.status !== 0 && values.status !== 1) fields.status = 'Choose active or inactive.';
  if (!Number.isInteger(values.sort_order) || values.sort_order < 0 || values.sort_order > 9999) fields.sort_order = 'Use a whole number from 0 to 9999.';
  if (values.icon && (values.icon.length > 50 || !icon_pattern.test(values.icon))) fields.icon = 'Use lowercase letters, digits, spaces, - or _.';
  if (values.type === 'child') {
    const parent_id = String(body.parent_menu || '');
    const parent = mongoose.isValidObjectId(parent_id) && parent_id !== id
      ? await Menu.findOne({ _id: parent_id, type: 'parent' }).select('_id').lean()
      : null;
    if (parent) values.parent_menu = parent._id;
    else fields.parent_menu = 'Choose a parent menu.';
    if (!values.url) fields.url = 'A child menu needs a URL.';
    if (before.type === 'parent' && await Menu.exists({ parent_menu: before._id })) fields.type = 'This parent still has child menus; move them first.';
  }
  if (values.url) {
    if (values.url.length > 200 || !url_pattern.test(values.url)) fields.url = 'URL must start with / and use a-z, 0-9, -, _ or /.';
    else if (await Menu.exists({ url: values.url, _id: { $ne: before._id } })) fields.url = 'Another menu already uses this URL.';
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  await Menu.updateOne({ _id: before._id }, { $set: values });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'menu_updated', target_type: 'menu', target_id: before._id,
    before, after: values, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_menu_status(req, res) {
  const id = String(req.body?.id || '');
  const status = Number(req.body?.status);
  const before = mongoose.isValidObjectId(id) ? await Menu.findById(id).select('status').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Menu not found.' }, request_id: req.id });
  if (status !== 0 && status !== 1) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid status.', fields: { status: 'Choose active or inactive.' } }, request_id: req.id });
  }

  await Menu.updateOne({ _id: before._id }, { $set: { status } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'menu_status_changed', target_type: 'menu', target_id: before._id,
    before: { status: before.status }, after: { status }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, status } });
}

export async function get_menu_by_ids(req, res) {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String).filter((id) => mongoose.isValidObjectId(id)).slice(0, 500);
  const menus = await Menu.find({ _id: { $in: ids } }).select('title url type is_hidden status').sort({ sort_order: 1, title: 1 }).lean();
  return res.json({ success: true, data: { menus } });
}
