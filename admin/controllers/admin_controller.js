import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';

import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { admin_management_paths, global_only_paths } from '../middleware/auth.js';
import { geography_options } from '../middleware/geography.js';

const page_size = 20;
const admin_search_fields = { name: 'Name', email_normalized: 'Email', phone: 'Phone' };
const log_search_fields = { action: 'Action', admin_name: 'Admin name' };
const email_pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phone_pattern = /^\+?[0-9 ]{7,20}$/;
const admin_fields = 'name email_normalized phone type is_active url_array additional_url_array country_id region_id can_view_all_regions auth_version';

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

  const filter = admin_scope(req.admin);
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

function admin_scope(admin, writable = false) {
  if (admin.can_view_all_regions) return {};
  const scope = { ...regional_fields(admin), can_view_all_regions: { $ne: true } };
  if (writable) scope.type = 1;
  return scope;
}

export async function admin_form(req, res) {
  const editing = req.path.toLowerCase().startsWith('/edit_admin');
  const id = req.body?.id;
  const [target, menus, geography] = await Promise.all([
    editing && mongoose.isObjectIdOrHexString(id) ? Admin.findOne({ _id: id, ...admin_scope(req.admin, true) }).select(admin_fields).lean() : null,
    Menu.find().select('title type parent_menu url is_hidden status').sort({ sort_order: 1, title: 1 }).lean(),
    geography_options(!editing),
  ]);
  if (editing && !target) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Administrator not found.' });
  return res.render('admin/add_admin', {
    title: editing ? 'Edit Admin' : 'Add Admin', active_url: '/admin_lists', target, geography,
    menus: menus.filter(menu => req.admin.can_view_all_regions || (!global_only_paths.has(menu.url) && !admin_management_paths.has(menu.url))),
    granted_ids: [...(target?.url_array ?? []), ...(target?.additional_url_array ?? [])].map(String),
  });
}

async function write_admin(before, actor, changes, { session }) {
  const leaving_global = before?.is_active && before.can_view_all_regions &&
    (changes.is_active === false || changes.can_view_all_regions === false || changes.type === 1);
  if (leaving_global) {
    const global = { type: 0, can_view_all_regions: true, country_id: null, region_id: null, is_active: true };
    await mongoose.connection.db.collection('counters').updateOne({ _id: 'global_admin_guard' }, { $inc: { sequence: 1 } }, { session });
    if (!await Admin.exists({ _id: actor._id, ...global }).session(session)) return 'ADMIN_CHANGED';
    if (!await Admin.exists({ _id: { $ne: before._id }, ...global }).session(session)) return 'LAST_ADMIN';
    if (String(actor._id) === String(before._id)) return changes.is_active === false ? 'SELF_DEACTIVATE' : 'SELF_SCOPE';
  }
  const next_scope = regional_fields(changes.region_id !== undefined ? changes : before);
  if (next_scope.region_id && changes.is_active !== false) {
    if (!await Country.exists({ _id: next_scope.country_id, is_active: true }).session(session)) return 'INVALID_REGION';
    const locked = await Region.updateOne({ _id: next_scope.region_id, country_id: next_scope.country_id, is_active: true },
      { $inc: { __v: 1 } }, { session, timestamps: false });
    if (!locked.matchedCount) return 'INVALID_REGION';
  }
  if (!before) {
    const [created] = await Admin.create([changes], { session });
    return created._id;
  }
  const update = { $set: changes };
  if (changes.is_active !== undefined && changes.is_active !== before.is_active) update.$inc = { auth_version: 1 };
  if (changes.region_id !== undefined && (String(before.region_id) !== String(changes.region_id) ||
      String(before.country_id) !== String(changes.country_id) || before.can_view_all_regions !== changes.can_view_all_regions)) {
    update.$inc = { auth_version: 1 };
  }
  const saved = await Admin.updateOne({ _id: before._id, auth_version: before.auth_version, ...admin_scope(actor, true) }, update, { session });
  if (!saved.matchedCount) return 'ADMIN_CHANGED';
  return before._id;
}

export async function save_admin_details(req, res) {
  const body = req.body ?? {};
  const editing = req.path.toLowerCase().startsWith('/update_');
  const id = body.id;
  const before = editing && mongoose.isObjectIdOrHexString(id)
    ? await Admin.findOne({ _id: id, ...admin_scope(req.admin, true) }).select(admin_fields).lean() : null;
  if (editing && !before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' } });
  const password = String(body.password ?? '');
  const type = Number(body.type);
  const can_view_all_regions = body.can_view_all_regions ?? (type === 0 && before?.can_view_all_regions === true);
  const values = {
    name: String(body.name ?? '').trim().slice(0, 100), email_normalized: String(body.email ?? '').trim().toLowerCase(),
    phone: String(body.phone ?? '').trim() || null, type, url_array: [], additional_url_array: [],
    can_view_all_regions, country_id: null, region_id: null,
  };
  const fields = {};
  if (!values.name) fields.name = 'Enter a name.';
  if (values.email_normalized.length > 254 || !email_pattern.test(values.email_normalized)) fields.email = 'Enter a valid email.';
  else if (await Admin.exists({ email_normalized: values.email_normalized, _id: { $ne: before?._id } })) fields.email = 'Another administrator uses this email.';
  if (values.phone && !phone_pattern.test(values.phone)) fields.phone = 'Enter a valid phone number.';
  if (![0, 1].includes(type) || typeof can_view_all_regions !== 'boolean' || (can_view_all_regions && type !== 0) ||
    (!req.admin.can_view_all_regions && (type !== 1 || can_view_all_regions))) fields.type = 'This access level cannot be assigned.';
  if (!before && (password.length < 12 || password.length > 200)) fields.password = 'Password must be 12 to 200 characters.';
  const self = before && String(before._id) === String(req.admin._id);
  if (self && (type !== before.type || can_view_all_regions !== before.can_view_all_regions)) {
    if (before.can_view_all_regions && !await Admin.exists({ _id: { $ne: before._id }, type: 0, can_view_all_regions: true, country_id: null, region_id: null, is_active: true })) {
      return res.status(409).json({ success: false, error: { code: 'LAST_ADMIN', message: 'The last active global administrator cannot be demoted.' } });
    }
    fields.type = 'You cannot change your own access level.';
  }
  if (!can_view_all_regions) {
    const assigned = req.admin.can_view_all_regions ? before : req.admin;
    for (const field of ['country_id', 'region_id']) {
      const chosen = body[field] ?? assigned?.[field];
      if (!mongoose.isObjectIdOrHexString(chosen) || (!req.admin.can_view_all_regions && String(chosen) !== String(req.admin[field]))) {
        fields[field] = 'Choose a valid assignment within your scope.';
      } else values[field] = chosen;
    }
  }
  if (type === 1) {
    const ids = [...new Set(Array.isArray(body.menu_ids) ? body.menu_ids : [])];
    const menus = ids.every(mongoose.isObjectIdOrHexString)
      ? await Menu.find({ _id: { $in: ids } }).select('is_hidden url').lean() : [];
    if (menus.length !== ids.length || (!req.admin.can_view_all_regions &&
      menus.some(menu => global_only_paths.has(menu.url) || admin_management_paths.has(menu.url)))) fields.menu_ids = 'One or more of the selected menus are unavailable.';
    values.url_array = menus.filter(menu => !menu.is_hidden).map(menu => menu._id);
    values.additional_url_array = menus.filter(menu => menu.is_hidden).map(menu => menu._id);
  }
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields } });
  if (before?.can_view_all_regions && !can_view_all_regions) {
    await mongoose.connection.db.collection('counters').updateOne({ _id: 'global_admin_guard' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  }
  const session = await mongoose.startSession();
  let saved;
  try {
    const changes = { ...values };
    if (!before) changes.password = createHash('md5').update(password).digest('hex');
    saved = await session.withTransaction(() => write_admin(before, req.admin, changes, { session }));
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { code: 'DUPLICATE', message: 'Another administrator uses this email.' } });
  } finally { await session.endSession(); }
  if (typeof saved === 'string') return res.status(saved === 'INVALID_REGION' ? 400 : 409)
    .json({ success: false, error: { code: saved, message: 'Check the active region and administrator access.' } });
  const permissions_changed = before && (before.type !== type || String(before.url_array) !== String(values.url_array) ||
    String(before.additional_url_array) !== String(values.additional_url_array) || String(before.region_id) !== String(values.region_id) ||
    before.can_view_all_regions !== can_view_all_regions);
  const changed_territory = before && String(before.region_id) !== String(values.region_id);
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, target_type: 'admin', target_id: saved,
    action: before ? permissions_changed ? 'admin_permissions_updated' : 'admin_updated' : 'admin_created',
    before, after: { ...values, is_active: before?.is_active ?? true }, request_id: req.id, ...regional_fields(changed_territory ? null : values),
  });
  return res.status(before ? 200 : 201).json({ success: true, data: { id: saved } });
}

export async function update_admin_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  if (!['true', 'false', '1', '0'].includes(value)) return res.status(400).json({ success: false, error: { message: 'Choose a valid status.' } });
  const is_active = value === 'true' || value === '1';
  const before = mongoose.isObjectIdOrHexString(id)
    ? await Admin.findOne({ _id: id, ...admin_scope(req.admin, true) }).select(admin_fields).lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' } });
  if (before.can_view_all_regions && !is_active) {
    await mongoose.connection.db.collection('counters').updateOne({ _id: 'global_admin_guard' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  } else if (!is_active && String(before._id) === String(req.admin._id)) {
    return res.status(400).json({ success: false, error: { code: 'SELF_DEACTIVATE', message: 'You cannot deactivate your own account.' } });
  }
  const session = await mongoose.startSession();
  let saved;
  try {
    saved = await session.withTransaction(() => write_admin(before, req.admin, { is_active }, { session }));
  } finally { await session.endSession(); }
  if (typeof saved === 'string') return res.status(saved === 'SELF_DEACTIVATE' ? 400 : 409)
    .json({ success: false, error: { code: saved, message: 'This administrator status cannot be changed.' } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'admin_status_changed', target_type: 'admin', target_id: id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
  });
  return res.json({ success: true, data: { id, is_active } });
}

export async function reset_admin_password(req, res) {
  const id = req.body?.id;
  const password = String(req.body?.password ?? '');
  const where = { _id: id, ...admin_scope(req.admin, true) };
  const before = mongoose.isObjectIdOrHexString(id) ? await Admin.findOne(where).select('auth_version country_id region_id').lean() : null;
  if (!before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Administrator not found.' } });
  if (password.length < 12 || password.length > 200) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: { password: 'Password must be 12 to 200 characters.' } } });
  }
  const saved = await Admin.updateOne({ ...where, auth_version: before.auth_version }, { $set: { password: createHash('md5').update(password).digest('hex') }, $inc: { auth_version: 1 } });
  if (!saved.matchedCount) return res.status(409).json({ success: false, error: { message: 'Administrator changed. Reload and try again.' } });
  if (String(before._id) === String(req.admin._id)) req.session.auth_version = before.auth_version + 1;
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'admin_password_reset', target_type: 'admin', target_id: id,
    before: null, after: null, request_id: req.id, ...regional_fields(before),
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
