import mongoose from 'mongoose';
import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';
import { City } from '../../shared/models/city.js';
import { Admin } from '../../shared/models/admin.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const currencies = new Set(Intl.supportedValuesOf('currency'));

export async function geography_list(req, res) {
  const is_region = req.path === '/region_list';
  const model = is_region ? Region : Country;
  const code_field = is_region ? 'code' : 'country_code';
  const search_fields = { unique_id: 'ID', name_en: 'English name', name_so: 'Somali name', [code_field]: 'Code' };
  const q = String(req.query.q ?? '').trim().slice(0, 100);
  const search_by = Object.hasOwn(search_fields, req.query.search_by) ? req.query.search_by : '';
  const status = ['0', '1'].includes(req.query.status) ? req.query.status : '';
  const country_id = is_region && mongoose.isObjectIdOrHexString(req.query.country_id) ? req.query.country_id : '';
  const filter = {};
  if (status) filter.is_active = status === '1';
  if (country_id) filter.country_id = country_id;
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = (search_by ? [search_by] : Object.keys(search_fields)).map((field) => ({ [field]: pattern }));
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
  const [records, total, countries] = await Promise.all([
    model.find(filter).sort({ name_en: 1, _id: 1 }).skip((page - 1) * 20).limit(20).lean(),
    model.countDocuments(filter),
    is_region ? Country.find().select('name_en').sort('name_en').lean() : [],
  ]);
  return res.render('geography/geography_list', {
    title: is_region ? 'Regions' : 'Countries', base_url: req.path, kind: is_region ? 'region' : 'country', records,
    countries, country_names: new Map(countries.map(row => [String(row._id), row.name_en])), search_fields,
    filters: { q, search_by, status, country_id }, page, total, pages: Math.max(1, Math.ceil(total / 20)),
  });
}

export async function geography_form(req, res) {
  const path = req.path.toLowerCase();
  const kind = path.includes('country') ? 'country' : 'region';
  const model = kind === 'country' ? Country : Region;
  const id = req.body?.id;
  const details = path.endsWith('_details');
  const editing = !path.startsWith('/add_');
  const record = editing && mongoose.isObjectIdOrHexString(id) ? await model.findById(id).lean() : null;
  if (editing && !record) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Location not found.' });
  const country_filter = record ? { $or: [{ is_active: true }, { _id: record.country_id }] } : { is_active: true };
  const countries = kind === 'region' ? await Country.find(country_filter).select('name_en').sort('name_en').lean() : [];
  return res.render('geography/geography_form', {
    title: (details ? 'Details for ' : editing ? 'Edit ' : 'Add ') + (kind === 'region' ? 'Region' : 'Country'),
    active_url: '/' + kind + '_list', kind, record, countries, details,
  });
}

export async function save_geography(req, res) {
  const path = req.path.toLowerCase();
  const is_region = path.includes('region');
  const kind = is_region ? 'region' : 'country';
  const model = is_region ? Region : Country;
  const body = req.body ?? {};
  const editing = path.startsWith('/update_');
  const status_only = path.includes('_status');
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(400).json({ success: false, error: { message: 'Choose a valid record.' } });
  if (typeof body.is_active !== 'boolean') return res.status(400).json({ success: false, error: { message: 'Choose a valid status.' } });
  const values = { is_active: body.is_active, updated_by: req.admin._id };
  if (!status_only) {
    for (const field of ['name_en', 'name_so']) {
      values[field] = typeof body[field] === 'string' ? body[field].normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
      if (!values[field] || values[field].length > 100) return res.status(400).json({ success: false, error: { message: 'Enter both names, up to 100 characters.' } });
    }
    if (is_region) {
      values.country_id = body.country_id;
      values.code = String(body.code ?? '').trim().toUpperCase();
      values.description = String(body.description ?? '').trim();
      if (!mongoose.isObjectIdOrHexString(values.country_id) || !/^[A-Z][A-Z0-9_-]{1,19}$/.test(values.code) || values.description.length > 500) {
        return res.status(400).json({ success: false, error: { message: 'Enter a valid country, region code and description.' } });
      }
    } else {
      values.country_code = String(body.country_code ?? '').trim().toUpperCase();
      values.phone_code = String(body.phone_code ?? '').trim();
      values.currency = String(body.currency ?? '').trim().toUpperCase();
      values.timezone = String(body.timezone ?? '').trim();
      if (!/^[A-Z]{2}$/.test(values.country_code) || !/^\+[1-9]\d{0,2}$/.test(values.phone_code) || !currencies.has(values.currency)) {
        return res.status(400).json({ success: false, error: { message: 'Enter a two-letter country code, phone prefix and valid currency code.' } });
      }
      try {
        if (!values.timezone || /^[+-]/.test(values.timezone)) throw new RangeError();
        new Intl.DateTimeFormat('en', { timeZone: values.timezone });
      } catch {
        return res.status(400).json({ success: false, error: { message: 'Enter a valid time zone identifier.' } });
      }
    }
  }
  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: kind }, { $setOnInsert: { sequence: 0 } }, { upsert: true });

  const session = await mongoose.startSession();
  try {
    const result = await session.withTransaction(async () => {
      const before = editing ? await model.findById(body.id).session(session).lean() : null;
      if (editing && !before) return { status: 404, message: 'Location not found.' };
      if (before && !values.is_active) {
        if (is_region) {
          if (await City.exists({ region_id: before._id, is_active: true }).session(session) ||
              await Admin.exists({ region_id: before._id, is_active: true }).session(session)) {
            return { status: 409, message: 'Deactivate the active cities and administrators in this region first.' };
          }
        } else if (await Region.exists({ country_id: before._id, is_active: true }).session(session)) {
          return { status: 409, message: 'Deactivate the active regions in this country first.' };
        }
      }
      if (is_region) {
        const country_id = values.country_id ?? before.country_id;
        if (before && String(country_id) !== String(before.country_id)) {
          if (await City.exists({ region_id: before._id }).session(session) || await Admin.exists({ region_id: before._id }).session(session)) {
            return { status: 409, message: 'A region with dependents requires an approved migration.' };
          }
        }
        const parent = await Country.updateOne({ _id: country_id, is_active: true }, { $inc: { __v: 1 } }, { session, timestamps: false });
        if (!parent.matchedCount) return { status: 400, message: 'Choose an active country.' };
      }
      let id = before?._id;
      if (before) await model.updateOne({ _id: id }, { $set: values }, { session });
      else {
        const counter = await counters.findOneAndUpdate({ _id: kind }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        if (!Number.isSafeInteger(counter?.sequence) || counter.sequence < 1) throw new Error('Invalid geographical sequence');
        const [record] = await model.create([{
          ...values, unique_id: (is_region ? 'REG-' : 'CTR-') + counter.sequence, created_by: req.admin._id,
        }], { session });
        id = record._id;
      }
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, target_type: kind, target_id: id,
        action: kind + (before ? '_updated' : '_created'), before, after: values, request_id: req.id,
        country_id: is_region ? values.country_id ?? before?.country_id : id, region_id: is_region ? id : null,
      }], { session });
      return { status: before ? 200 : 201, id };
    });
    if (result.message) return res.status(result.status).json({ success: false, error: { message: result.message } });
    return res.status(result.status).json({ success: true, data: { id: result.id } });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return res.status(409).json({ success: false, error: { message: 'That name or code is already in use.' } });
  } finally {
    await session.endSession();
  }
}
