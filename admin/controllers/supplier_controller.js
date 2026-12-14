import mongoose from 'mongoose';
import { regional_context, regional_fields } from '../../shared/utils/regional_scope.js';
import { City } from '../../shared/models/city.js';
import { Supplier } from '../../shared/models/supplier.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { supplier_types, valid_code } from '../../shared/constants/procurement.js';

const search_fields = { name: 'Name', contact_name: 'Contact', phone: 'Phone', location: 'Location', unique_id: 'ID' };

export async function list_supplier(req, res) {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, req.query.search_by) ? req.query.search_by : '';
  const status = ['0', '1'].includes(req.query.status) ? req.query.status : '';
  const supplier_type = valid_code(req.query.supplier_type, supplier_types) ? String(req.query.supplier_type) : '';
  const city_id = mongoose.isValidObjectId(String(req.query.city_id || '')) ? String(req.query.city_id) : '';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const filter = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const digits = q.replace(/\D/g, '');
    const phone_pattern = digits ? new RegExp(digits) : pattern;
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: field === 'phone' ? phone_pattern : pattern }));
  }
  if (status) filter.is_active = status === '1';
  if (supplier_type) filter.supplier_type = Number(supplier_type);
  if (city_id) {
    if (await City.exists({ _id: city_id })) filter.city_ids = city_id;
    else filter._id = { $exists: false };
  }
  const [suppliers, total, cities] = await Promise.all([
    Supplier.find(filter).select('unique_id name supplier_type contact_name phone location is_active created_at')
      .sort({ name: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean(),
    Supplier.countDocuments(filter), City.find().select('name_en').sort({ name_en: 1 }).lean(),
  ]);
  return res.render('supplier/supplier_list', { title: 'Suppliers', suppliers, cities, supplier_types, search_fields,
    filters: { q, search_by, status, supplier_type, city_id }, page, total, pages: Math.max(1, Math.ceil(total / 20)) });
}

export async function supplier_form(req, res) {
  const editing = req.path !== '/add_supplier';
  const details = req.path === '/supplier_details';
  const id = String(req.body?.id ?? '');
  const supplier = editing && mongoose.isValidObjectId(id) ? await Supplier.findById(id).lean() : null;
  if (editing && !supplier) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Supplier not found.' });
  const cities = await City.find({ $or: [{ is_active: true }, { _id: { $in: supplier?.city_ids || [] } }] }).select('name_en is_active').sort({ name_en: 1 }).lean();
  const title = details ? `Supplier Details — ${supplier.name}` : supplier ? `Edit Supplier — ${supplier.name}` : 'Add Supplier';
  const visible_cities = new Set(cities.map(city => String(city._id)));
  const shared = !req.admin.can_view_all_regions && (supplier?.city_ids ?? []).some(city => !visible_cities.has(String(city)));
  return res.render('supplier/supplier_form', { title, shared, active_url: '/supplier_list', supplier, details, cities, supplier_types, use_select2: true });
}

export async function save_supplier(req, res) {
  const body = req.body || {};
  const editing = req.path === '/update_supplier_details';
  const id = String(body.id || '');
  const before = editing && mongoose.isValidObjectId(id) ? await Supplier.findById(id).lean() : null;
  if (editing && !before) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Supplier not found.' } });
  const phone = String(body.phone || '').trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
  const email = String(body.email || '').trim().toLowerCase();
  const fields = {};
  const city_ids = new Set();
  if (Array.isArray(body.city_ids)) {
    for (const city_id of body.city_ids) {
      if (!(typeof city_id === 'string' && mongoose.isObjectIdOrHexString(city_id))) {
        fields.city_ids = 'Choose valid supply cities.';
        break;
      }
      city_ids.add(city_id.toLowerCase());
    }
  }
  const values = {
    name: String(body.name || '').trim().replace(/\s+/g, ' '), supplier_type: Number(body.supplier_type),
    contact_name: String(body.contact_name || '').trim(), phone, email: email || null,
    location: String(body.location || '').trim(), address: String(body.address || '').trim().slice(0, 300),
    notes: String(body.notes || '').trim().slice(0, 1000), is_active: body.is_active, city_ids: [...city_ids], updated_by: req.admin._id,
  };
  if (!values.name || values.name.length > 100) fields.name = 'Enter a supplier name of up to 100 characters.';
  if (!values.contact_name || values.contact_name.length > 100) fields.contact_name = 'Enter a contact name of up to 100 characters.';
  if (!values.location || values.location.length > 150) fields.location = 'Enter a physical location of up to 150 characters.';
  if (!/^\+?\d{7,15}$/.test(phone)) fields.phone = 'Enter a phone number with 7–15 digits and an optional country prefix.';
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) fields.email = 'Enter a valid email address.';
  if (!valid_code(body.supplier_type, supplier_types)) fields.supplier_type = 'Choose a supplier type.';
  if (typeof values.is_active !== 'boolean') fields.is_active = 'Choose an active status.';
  const scope = regional_context.getStore();
  const scoped_cities = new Set((scope.city_ids ?? []).map(String));
  const outside = scope.global ? [] : (before?.city_ids ?? []).filter(city => !scoped_cities.has(String(city)));
  if (outside.length) {
    for (const field of ['name', 'supplier_type', 'contact_name', 'phone', 'email', 'location', 'address', 'notes', 'is_active']) {
      if ((values[field] ?? '') !== (before[field] ?? '')) fields[field] = 'Only a global administrator can edit shared supplier details.';
    }
  }
  if (!fields.city_ids) {
    if (!city_ids.size && !outside.length) fields.city_ids = 'Choose at least one supply city.';
    else if (city_ids.size + outside.length > 100) fields.city_ids = 'Choose at most 100 supply cities.';
    else {
      const available = await City.countDocuments({ _id: { $in: values.city_ids },
        $or: [{ is_active: true }, { _id: { $in: before?.city_ids ?? [] } }] });
      if (available !== city_ids.size) fields.city_ids = 'Some selected supply cities are unavailable.';
    }
  }
  if (Object.keys(fields).length) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: fields.city_ids || 'Check the highlighted fields.', fields } });
  }
  const local_values = { ...values };
  values.city_ids = [...values.city_ids, ...outside];
  let supplier_id = id;
  if (before) {
    const result = await Supplier.updateOne({ _id: id, updated_at: before.updated_at }, { $set: values }, { runValidators: true });
    if (!result.matchedCount) return res.status(409).json({ success: false, error: { code: 'SUPPLIER_CHANGED', message: 'This supplier changed. Reload it before saving.' } });
  } else {
    supplier_id = new mongoose.Types.ObjectId();
    await Supplier.create({ _id: supplier_id, unique_id: `SUP-${supplier_id.toString().toUpperCase()}`, ...values, created_by: req.admin._id });
  }
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: before ? 'supplier_updated' : 'supplier_created',
    target_type: 'supplier', target_id: supplier_id,
    before: before && { ...before, city_ids: scope.global ? before.city_ids : before.city_ids.filter(city => scoped_cities.has(String(city))) },
    after: local_values, request_id: req.id, ...regional_fields(req.admin),
  });
  if (before && before.is_active !== values.is_active) {
    await ActivityLog.create({
      admin_id: req.admin._id, admin_name: req.admin.name, action: 'supplier_status_changed', target_type: 'supplier', target_id: supplier_id,
      before: { is_active: before.is_active }, after: { is_active: values.is_active }, request_id: req.id, ...regional_fields(req.admin),
    });
  }
  return res.status(before ? 200 : 201).json({ success: true, data: { id: supplier_id } });
}

export async function update_supplier_status(req, res) {
  const id = String(req.body?.id || '');
  const value = String(req.body?.is_active);
  if (!mongoose.isValidObjectId(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid supplier and status.' } });
  }
  const is_active = value === 'true';
  const filter = { _id: id, is_active: !is_active };
  const scope = regional_context.getStore();
  if (!scope.global) filter.city_ids = { $not: { $elemMatch: { $nin: scope.city_ids } } };
  const before = await Supplier.findOneAndUpdate(filter,
    { $set: { is_active, updated_by: req.admin._id } }).select('is_active').lean();
  if (!before) return res.status(409).json({ success: false, error: { code: 'SUPPLIER_CHANGED', message: 'Supplier unavailable or already has this status.' } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'supplier_status_changed', target_type: 'supplier',
    target_id: id, before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(req.admin),
  });
  return res.json({ success: true });
}

