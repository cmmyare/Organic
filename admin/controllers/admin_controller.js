import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';

const page_size = 20;
const admin_search_fields = { name: 'Name', email_normalized: 'Email', phone: 'Phone' };
const log_search_fields = { action: 'Action', admin_name: 'Admin name' };
const email_pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phone_pattern = /^\+?[0-9 ]{7,20}$/;
const admin_fields = 'name email_normalized phone type is_active url_array additional_url_array';

export async function login(req, res, next) {
  if (req.method === 'GET') {
    if (req.session.admin_id) return res.redirect('/dashboard');
    return res.render('pages/login', { title: 'Sign in', email: '', error: null });
  }

  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
  const password = String(req.body.password || '').slice(0, 200);
  if (!email || !password) {
    return res.status(400).render('pages/login', { title: 'Sign in', email, error: 'Enter your email and password.' });
  }

  const admin = await Admin.findOne({ email_normalized: email }).select('+password type is_active auth_version').lean();
  const password_ok = admin?.password === createHash('md5').update(password).digest('hex');
  if (!admin || !password_ok || !admin.is_active) {
    req.log.warn({ event: 'admin_login_failed', email }, 'admin login failed');
    return res.status(401).render('pages/login', { title: 'Sign in', email, error: 'Invalid email or password.' });
  }

  req.session.regenerate((error) => {
    if (error) return next(error);
    req.session.admin_id = String(admin._id);
    req.session.auth_version = admin.auth_version;
    req.session.save(async (save_error) => {
      if (save_error) return next(save_error);
      await Admin.updateOne({ _id: admin._id }, { $set: { last_login_at: new Date() } });
      req.log.info({ event: 'admin_login_success', admin_id: String(admin._id) }, 'admin logged in');
      return res.redirect('/dashboard');
    });
  });
}

export function logout(req, res, next) {
  const admin_id = req.session.admin_id;
  req.session.destroy((error) => {
    if (error) return next(error);
    req.log.info({ event: 'admin_logout', admin_id }, 'admin logged out');
    res.clearCookie(req.app.get('session_cookie_name'));
    return res.redirect('/login');
  });
}

export function dashboard(req, res) {
  return res.render('pages/dashboard', { title: 'Dashboard' });
}

export async function list_admin(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(admin_search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const status = ['0', '1'].includes(String(input.status)) ? String(input.status) : '';
  const type = ['0', '1'].includes(String(input.type)) ? String(input.type) : '';
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(admin_search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (type) filter.type = Number(type);

  const [admins, total] = await Promise.all([
    Admin.find(filter).select(`${admin_fields} last_login_at created_at`).sort({ created_at: -1 })
      .skip((page - 1) * page_size).limit(page_size).lean(),
    Admin.countDocuments(filter),
  ]);
  return res.render('admin/admin_list', {
    title: 'Admin List', admins, search_fields: admin_search_fields, filters: { q, search_by, status, type }, page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}

export async function add_admin(req, res) {
  const menus = await Menu.find({}).select('title type parent_menu url is_hidden status').sort({ sort_order: 1, title: 1 }).lean();
  return res.render('admin/add_admin', { title: 'Add Admin', active_url: '/admin_lists', target: null, menus, granted_ids: [] });
}

export async function edit_admin(req, res) {
  const id = String(req.body.id || '');
  const [target, menus] = await Promise.all([
    mongoose.isValidObjectId(id) ? Admin.findById(id).select(admin_fields).lean() : null,
    Menu.find({}).select('title type parent_menu url is_hidden status').sort({ sort_order: 1, title: 1 }).lean(),
  ]);
  if (!target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Administrator not found.' });
  const granted_ids = [...target.url_array, ...(target.additional_url_array || [])].map(String);
  return res.render('admin/add_admin', { title: 'Edit Admin', active_url: '/admin_lists', target, menus, granted_ids });
}

export async function save_admin_details(req, res) {
  const body = req.body || {};
  const password = String(body.password || '');
  const values = {
    name: String(body.name || '').trim().slice(0, 100),
    email_normalized: String(body.email || '').trim().toLowerCase(),
    phone: String(body.phone || '').trim() || null,
    type: Number(body.type),
    url_array: [],
    additional_url_array: [],
  };

  const fields = {};
  if (!values.name) fields.name = 'Enter a name.';
  if (values.email_normalized.length > 254 || !email_pattern.test(values.email_normalized)) fields.email = 'Enter a valid email.';
  else if (await Admin.exists({ email_normalized: values.email_normalized })) fields.email = 'Another administrator uses this email.';
  if (values.phone && !phone_pattern.test(values.phone)) fields.phone = 'Enter a valid phone number.';
  if (values.type !== 0 && values.type !== 1) fields.type = 'Choose Admin or Sub Admin.';
  if (password.length < 12 || password.length > 200) fields.password = 'Password must be 12 to 200 characters.';
  if (values.type === 1) {
    const menu_ids = [...new Set((Array.isArray(body.menu_ids) ? body.menu_ids : []).map(String))];
    const menus = menu_ids.every((menu_id) => mongoose.isValidObjectId(menu_id))
      ? await Menu.find({ _id: { $in: menu_ids } }).select('is_hidden').lean()
      : [];
    if (menus.length !== menu_ids.length) fields.menu_ids = 'One of the selected menus no longer exists. Reload the page.';
    values.url_array = menus.filter((menu) => !menu.is_hidden).map((menu) => menu._id);
    values.additional_url_array = menus.filter((menu) => menu.is_hidden).map((menu) => menu._id);
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  const admin = await Admin.create({ ...values, password: createHash('md5').update(password).digest('hex') });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'admin_created', target_type: 'admin', target_id: admin._id,
    before: null, after: { ...values, is_active: true }, request_id: req.id,
  });
  return res.status(201).json({ success: true, data: { id: String(admin._id) } });
}

export async function update_admin_details(req, res) {
  const body = req.body || {};
  const id = String(body.id || '');
  const before = mongoose.isValidObjectId(id) ? await Admin.findById(id).select(admin_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' }, request_id: req.id });

  const values = {
    name: String(body.name || '').trim().slice(0, 100),
    email_normalized: String(body.email || '').trim().toLowerCase(),
    phone: String(body.phone || '').trim() || null,
    type: Number(body.type),
    url_array: [],
    additional_url_array: [],
  };

  const fields = {};
  if (!values.name) fields.name = 'Enter a name.';
  if (values.email_normalized.length > 254 || !email_pattern.test(values.email_normalized)) fields.email = 'Enter a valid email.';
  else if (await Admin.exists({ email_normalized: values.email_normalized, _id: { $ne: before._id } })) fields.email = 'Another administrator uses this email.';
  if (values.phone && !phone_pattern.test(values.phone)) fields.phone = 'Enter a valid phone number.';
  if (values.type !== 0 && values.type !== 1) fields.type = 'Choose Admin or Sub Admin.';
  if (values.type === 1) {
    const menu_ids = [...new Set((Array.isArray(body.menu_ids) ? body.menu_ids : []).map(String))];
    const menus = menu_ids.every((menu_id) => mongoose.isValidObjectId(menu_id))
      ? await Menu.find({ _id: { $in: menu_ids } }).select('is_hidden').lean()
      : [];
    if (menus.length !== menu_ids.length) fields.menu_ids = 'One of the selected menus no longer exists. Reload the page.';
    values.url_array = menus.filter((menu) => !menu.is_hidden).map((menu) => menu._id);
    values.additional_url_array = menus.filter((menu) => menu.is_hidden).map((menu) => menu._id);
  }

  if (before.type === 0 && before.is_active && values.type === 1 &&
      !(await Admin.exists({ _id: { $ne: before._id }, type: 0, is_active: true }))) {
    return res.status(409).json({ success: false, error: { code: 'LAST_ADMIN', message: 'This is the last active Admin and cannot be changed to Sub Admin.' }, request_id: req.id });
  }
  if (String(before._id) === String(req.admin._id) && values.type !== before.type) fields.type = 'You cannot change your own type.';
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields }, request_id: req.id });
  }

  await Admin.updateOne({ _id: before._id }, { $set: values });
  const permissions_changed = before.type !== values.type ||
    String(before.url_array) !== String(values.url_array) || String(before.additional_url_array) !== String(values.additional_url_array);
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: permissions_changed ? 'admin_permissions_updated' : 'admin_updated',
    target_type: 'admin', target_id: before._id, before, after: { ...values, is_active: before.is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function update_admin_status(req, res) {
  const id = String(req.body?.id || '');
  const is_active = req.body?.is_active === true || req.body?.is_active === 'true' || req.body?.is_active === '1';
  const before = mongoose.isValidObjectId(id) ? await Admin.findById(id).select('type is_active').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' }, request_id: req.id });
  if (before.type === 0 && before.is_active && !is_active &&
      !(await Admin.exists({ _id: { $ne: before._id }, type: 0, is_active: true }))) {
    return res.status(409).json({ success: false, error: { code: 'LAST_ADMIN', message: 'This is the last active Admin and cannot be deactivated.' }, request_id: req.id });
  }
  if (String(before._id) === String(req.admin._id) && !is_active) {
    return res.status(400).json({ success: false, error: { code: 'SELF_DEACTIVATE', message: 'You cannot deactivate your own account.' }, request_id: req.id });
  }

  await Admin.updateOne({ _id: before._id }, { $set: { is_active } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'admin_status_changed', target_type: 'admin', target_id: before._id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id,
  });
  return res.json({ success: true, data: { id, is_active } });
}

export async function reset_admin_password(req, res) {
  const id = String(req.body?.id || '');
  const password = String(req.body?.password || '');
  const before = mongoose.isValidObjectId(id) ? await Admin.findById(id).select('auth_version').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' }, request_id: req.id });
  if (password.length < 12 || password.length > 200) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: { password: 'Password must be 12 to 200 characters.' } }, request_id: req.id });
  }

  await Admin.updateOne({ _id: before._id }, { $set: { password: createHash('md5').update(password).digest('hex') }, $inc: { auth_version: 1 } });
  if (String(before._id) === String(req.admin._id)) req.session.auth_version = before.auth_version + 1;
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'admin_password_reset', target_type: 'admin', target_id: before._id,
    before: null, after: null, request_id: req.id,
  });
  return res.json({ success: true, data: { id } });
}

export async function list_activity_logs(req, res) {
  const input = { ...req.query, ...req.body };
  const q = String(input.q || '').trim().slice(0, 50);
  const search_by = Object.hasOwn(log_search_fields, String(input.search_by)) ? String(input.search_by) : '';
  const record_types = ActivityLog.schema.path('target_type').enumValues;
  const target_type = record_types.includes(String(input.target_type)) ? String(input.target_type) : '';
  const from = business_time_to_utc(String(input.from_date || '').slice(0, 10), req.app.locals.timezone);
  const to = business_time_to_utc(String(input.to_date || '').slice(0, 10), req.app.locals.timezone);
  const page = Math.max(1, Number.parseInt(input.page, 10) || 1);

  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(log_search_fields)).map((field) => ({ [field]: pattern }));
  }
  if (target_type) filter.target_type = target_type;
  if (from || to) filter.created_at = {};
  if (from) filter.created_at.$gte = from;
  if (to) filter.created_at.$lt = new Date(to.getTime() + 86_400_000);

  const [logs, total] = await Promise.all([
    ActivityLog.find(filter).sort({ created_at: -1 }).skip((page - 1) * page_size).limit(page_size).lean(),
    ActivityLog.countDocuments(filter),
  ]);
  return res.render('admin/activity_logs', {
    title: 'Activity Logs', logs, record_types, search_fields: log_search_fields,
    filters: { q, search_by, target_type, from_date: from ? String(input.from_date).slice(0, 10) : '', to_date: to ? String(input.to_date).slice(0, 10) : '' },
    page, total, pages: Math.max(1, Math.ceil(total / page_size)),
  });
}
