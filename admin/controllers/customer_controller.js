import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Country } from '../../shared/models/country.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { District } from '../../shared/models/district.js';
import { add_address_routes, find_delivery_zone } from '../../shared/services/delivery.js';
import { business_time_to_utc } from '../../shared/utils/business_time.js';
import { parse_coordinate } from '../../shared/utils/geo.js';
import { mask_phone, normalize_phone } from '../../shared/utils/phone.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';
import { geography_filter, geography_options } from '../middleware/geography.js';

const search_fields = { unique_id: 'Customer ID', name: 'Customer name', phone: 'Phone', business_name: 'Business name' };
const classifications = { PERSONAL: 'Personal', BUSINESS: 'Business' };
const languages = { so: 'Somali', en: 'English' };
const sources = { ADMIN: 'Admin', APP: 'Mobile app' };
const email_pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const date_pattern = /^\d{4}-\d{2}-\d{2}$/;

export async function list_customer(req, res) {
  let input = req.query;
  if (req.method === 'POST') input = req.body ?? {};
  const filters = { q: String(input.q ?? '').trim().slice(0, 100), search_by: '', from_date: '', to_date: '', country_id: '', region_id: '',
    city_id: '', customer_type_id: '', account_classification: '', registration_source: '', status: '' };
  const filter = {};
  Object.assign(filters, geography_filter(input, filter));
  if (typeof input.search_by === 'string' && Object.hasOwn(search_fields, input.search_by)) filters.search_by = input.search_by;
  for (const field of ['city_id', 'customer_type_id']) {
    if (typeof input[field] !== 'string' || !mongoose.isObjectIdOrHexString(input[field])) continue;
    filters[field] = input[field];
    filter[field] = input[field];
  }
  for (const [field, values] of [['account_classification', classifications], ['registration_source', sources]]) {
    if (typeof input[field] !== 'string' || !Object.hasOwn(values, input[field])) continue;
    filters[field] = input[field];
    filter[field] = input[field];
  }
  if (['0', '1'].includes(input.status)) {
    filters.status = input.status;
    filter.is_active = input.status === '1';
  }
  for (const [name, operator] of [['from_date', '$gte'], ['to_date', '$lt']]) {
    if (typeof input[name] !== 'string' || !date_pattern.test(input[name])) continue;
    const date = business_time_to_utc(input[name], req.app.locals.timezone);
    if (!date) continue;
    if (name === 'to_date') date.setTime(date.getTime() + 86_400_000);
    filters[name] = input[name];
    filter.created_at ??= {};
    filter.created_at[operator] = date;
  }
  if (filters.q) {
    const text = filters.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(text, 'i');
    const digits = filters.q.replace(/\D/g, '').replace(/^0+/, '');
    filter.$or = [];
    if (['', 'unique_id'].includes(filters.search_by)) filter.$or.push({ unique_id: pattern });
    if (['', 'business_name'].includes(filters.search_by)) filter.$or.push({ 'business_details.business_name': pattern });
    if (['', 'name'].includes(filters.search_by)) {
      const words = [];
      for (const word of text.split(/\s+/)) words.push({ $or: [{ first_name: new RegExp(word, 'i') }, { last_name: new RegExp(word, 'i') }] });
      filter.$or.push({ $and: words });
    }
    if (['', 'phone'].includes(filters.search_by) && digits.length >= 3) filter.$or.push({ normalized_phone: new RegExp(digits) });
    if (!filter.$or.length) filter.$or.push({ _id: { $exists: false } });
  }
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page, 10) || 1));
  const [customers, total, cities, geography] = await Promise.all([
    Customer.find(filter).select('unique_id first_name last_name phone city_id customer_type_id account_classification business_details.business_name registration_source is_phone_verified is_active created_at')
      .sort({ created_at: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
    Customer.countDocuments(filter),
    City.find().select('name_en country_id region_id customer_types').sort('name_en').lean(),
    geography_options(),
  ]);
  const city_names = new Map();
  const type_names = new Map();
  const type_options = [];
  for (const city of cities) {
    city_names.set(String(city._id), city.name_en);
    for (const type of city.customer_types ?? []) {
      type_names.set(String(type._id), type.name);
      type_options.push([type._id, `${type.name} · ${city.name_en}`, city._id, city.country_id, city.region_id]);
    }
  }
  return res.render('customer/customer_list', { title: 'Customers', customers, total, page, pages: Math.max(1, Math.ceil(total / 20)),
    filters, search_fields, classifications, sources, cities, city_names, type_names, type_options, geography });
}

export async function customer_form(req, res) {
  const editing = req.path === '/edit_customer';
  const id = req.body?.id;
  let customer = null;
  let has_addresses = false;
  if (editing) {
    if (mongoose.isObjectIdOrHexString(id)) customer = await Customer.findById(id).lean();
    if (!customer) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer not found.' });
    has_addresses = Boolean(await CustomerAddress.exists({ customer_id: customer._id }));
  }
  const city_filter = { is_active: true };
  if (customer) {
    delete city_filter.is_active;
    Object.assign(city_filter, regional_fields(customer), { $or: [{ is_active: true }, { _id: customer.city_id }] });
  }
  const [cities, geography] = await Promise.all([
    City.find(city_filter).select('name_en country_id region_id customer_types').sort('name_en').lean(), geography_options(!editing),
  ]);
  const types = [];
  for (const city of cities) {
    for (const type of city.customer_types ?? []) {
      const selected = customer?.customer_type_id.equals(type._id) === true;
      if (type.is_active || selected) types.push({ ...type, city, selected });
    }
  }
  let title = 'Add Customer';
  if (customer) title = `Edit Customer — ${customer.unique_id}`;
  return res.render('customer/customer_form', { title, active_url: '/customer_list', customer, has_addresses, cities, types, geography, languages });
}

export async function save_customer(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_customer_details';
  if (editing && !mongoose.isObjectIdOrHexString(body.id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Customer not found.' } });
  const fields = {};
  const text = {};
  for (const [field, limit, required] of [
    ['first_name', 60, 'Enter a first name.'], ['last_name', 60, 'Enter a last name.'], ['phone', 30, 'Enter a phone number.'], ['email', 254], ['notes', 1000],
    ['business_name', 150], ['contact_person', 100], ['contact_phone', 30], ['registration_number', 60], ['business_address', 300],
  ]) {
    const value = body[field] ?? '';
    text[field] = '';
    if (typeof value !== 'string' || value.trim().length > limit) fields[field] = `Use up to ${limit} characters.`;
    else {
      text[field] = value.normalize('NFKC').trim();
      if (required && !text[field]) fields[field] = required;
    }
  }
  if (text.email && !email_pattern.test(text.email)) fields.email = 'Enter a valid email address.';
  const preferred_language = body.preferred_language ?? 'so';
  if (typeof preferred_language !== 'string' || !Object.hasOwn(languages, preferred_language)) fields.preferred_language = 'Choose a language.';
  if (typeof body.is_active !== 'boolean') fields.is_active = 'Choose an active status.';
  if (!mongoose.isObjectIdOrHexString(body.city_id)) fields.city_id = 'Choose a city.';
  if (!mongoose.isObjectIdOrHexString(body.customer_type_id)) fields.customer_type_id = 'Choose a customer type.';
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields } });

  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: 'customer' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      let before = null;
      if (editing) {
        before = await Customer.findById(body.id).session(session).lean();
        if (!before) return { status: 404, code: 'NOT_FOUND', message: 'Customer not found.' };
      }
      const city = await City.findById(body.city_id).select('country_id region_id customer_types is_active').session(session).lean();
      const same_city = before !== null && city !== null && before.city_id.equals(city._id);
      if (!city?.region_id || (!city.is_active && !same_city)) return { fields: { city_id: 'Choose an active city.' } };
      for (const field of ['country_id', 'region_id']) {
        if (body[field] && String(body[field]) !== String(city[field])) return { fields: { [field]: 'This selection does not match the city.' } };
      }
      if (before && String(before.region_id) !== String(city.region_id)) {
        return { status: 409, code: 'REGION_LOCKED', message: 'A customer cannot be moved to another region here.' };
      }
      if (before && !same_city && await CustomerAddress.exists({ customer_id: before._id }).session(session)) {
        return { status: 409, code: 'CITY_LOCKED', message: 'This customer has delivery addresses, so the city cannot change.' };
      }
      const type = (city.customer_types ?? []).find((row) => row._id.equals(body.customer_type_id));
      if (!type || (!type.is_active && !before?.customer_type_id.equals(type._id))) {
        return { fields: { customer_type_id: 'Choose an active customer type for this city.' } };
      }
      const country = await Country.findById(city.country_id).select('phone_code').session(session).lean();
      const phone = normalize_phone(text.phone, country.phone_code);
      if (!phone) return { fields: { phone: `Enter a valid phone number. Local numbers use ${country.phone_code}.` } };
      let business_details = null;
      if (type.account_classification === 'BUSINESS') {
        if (!text.business_name) return { fields: { business_name: 'Enter the business name.' } };
        let contact_phone;
        if (text.contact_phone) {
          contact_phone = normalize_phone(text.contact_phone, country.phone_code)?.normalized_phone;
          if (!contact_phone) return { fields: { contact_phone: 'Enter a valid contact phone number.' } };
        }
        business_details = { business_name: text.business_name, contact_person: text.contact_person, contact_phone,
          registration_number: text.registration_number, business_address: text.business_address };
      }
      const values = {
        ...regional_fields(city), city_id: city._id, customer_type_id: type._id, account_classification: type.account_classification,
        first_name: text.first_name, last_name: text.last_name, ...phone, email: text.email.toLowerCase() || null, preferred_language,
        business_details, is_active: body.is_active, notes: text.notes, updated_by: req.admin._id,
      };
      if (before && before.normalized_phone !== phone.normalized_phone) values.is_phone_verified = false;
      // Write to the city so a concurrent customer type change conflicts with this registration.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });

      let customer = before;
      if (before) await Customer.updateOne({ _id: before._id }, { $set: values, $inc: { __v: 1 } }, { session, runValidators: true });
      else {
        const counter = await counters.findOneAndUpdate({ _id: 'customer' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        [customer] = await Customer.create([{ ...values, unique_id: 'CUS-' + counter.sequence, registration_source: 'ADMIN',
          is_phone_verified: false, created_by: req.admin._id }], { session });
      }
      const audit = { admin_id: req.admin._id, admin_name: req.admin.name, target_type: 'customer', target_id: customer._id, request_id: req.id, ...regional_fields(city) };
      const after = { unique_id: customer.unique_id, city_id: city._id, customer_type_id: type._id, account_classification: type.account_classification,
        preferred_language, is_active: body.is_active, phone: mask_phone(phone.normalized_phone) };
      const logs = [];
      if (!before) logs.push({ ...audit, action: 'customer_created', after });
      else {
        const old = { unique_id: before.unique_id, city_id: before.city_id, customer_type_id: before.customer_type_id, account_classification: before.account_classification,
          preferred_language: before.preferred_language, is_active: before.is_active, phone: mask_phone(before.normalized_phone) };
        after.changed_fields = [];
        for (const field of ['first_name', 'last_name', 'normalized_phone', 'email', 'business_details', 'notes']) {
          if (JSON.stringify(before[field] ?? null) !== JSON.stringify(values[field] ?? null)) after.changed_fields.push(field);
        }
        logs.push({ ...audit, action: 'customer_updated', before: old, after });
        if (before.is_active !== body.is_active) {
          logs.push({ ...audit, action: 'customer_status_changed', before: { is_active: before.is_active }, after: { is_active: body.is_active } });
        }
      }
      await ActivityLog.insertMany(logs, { session });
      return { id: customer._id, unique_id: customer.unique_id };
    });
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.normalized_phone) throw error;
    const message = 'This phone number cannot be registered. Ask a General Admin to review it.';
    return res.status(409).json({ success: false, error: { code: 'REGISTRATION_CONFLICT', message, fields: { phone: message } } });
  } finally {
    await session.endSession();
  }
  if (result.fields) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: result.fields } });
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data: { id: result.id, unique_id: result.unique_id } });
}

export async function update_customer_status(req, res) {
  const id = req.body?.id;
  const value = String(req.body?.is_active);
  if (!mongoose.isObjectIdOrHexString(id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid customer and status.' } });
  }
  const is_active = value === 'true';
  const before = await Customer.findOneAndUpdate({ _id: id, is_active: !is_active }, { $set: { is_active, updated_by: req.admin._id }, $inc: { __v: 1 } },
    { returnDocument: 'before' }).select('is_active country_id region_id').lean();
  if (!before) return res.status(409).json({ success: false, error: { code: 'CUSTOMER_CHANGED', message: 'Customer unavailable or already has this status.' } });
  await ActivityLog.create({
    admin_id: req.admin._id, admin_name: req.admin.name, action: 'customer_status_changed', target_type: 'customer', target_id: id,
    before: { is_active: before.is_active }, after: { is_active }, request_id: req.id, ...regional_fields(before),
  });
  return res.json({ success: true, data: { id, is_active } });
}

export async function customer_details(req, res) {
  const id = req.body?.id;
  let customer = null;
  if (mongoose.isObjectIdOrHexString(id)) {
    customer = await Customer.findById(id).populate('country_id region_id', 'name_en').populate('city_id', 'name_en customer_types').lean();
  }
  if (!customer) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer not found.' });
  const addresses = await CustomerAddress.find({ customer_id: customer._id }).populate('district_id', 'name')
    .sort({ is_default: -1, created_at: 1, _id: 1 }).lean();
  await add_address_routes(customer.city_id?._id, addresses);
  const activity = await ActivityLog.find({ target_id: { $in: [customer._id, ...addresses.map((address) => address._id)] } })
    .select('action admin_name created_at').sort({ created_at: -1 }).limit(20).lean();
  const type = customer.city_id?.customer_types.find((row) => row._id.equals(customer.customer_type_id));
  return res.render('customer/customer_details', { title: `Customer Details — ${customer.unique_id}`, active_url: '/customer_list',
    customer, type, addresses, activity, classifications, languages, sources });
}

export async function list_customer_address(req, res) {
  const id = req.body?.id;
  let customer = null;
  if (mongoose.isObjectIdOrHexString(id)) customer = await Customer.findById(id).select('unique_id first_name last_name city_id').lean();
  if (!customer) return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer not found.' });
  const addresses = await CustomerAddress.find({ customer_id: customer._id }).populate('district_id', 'name')
    .sort({ is_default: -1, created_at: 1, _id: 1 }).lean();
  await add_address_routes(customer.city_id, addresses);
  return res.render('customer/customer_address_list', { title: `Addresses — ${customer.unique_id} ${customer.first_name} ${customer.last_name}`,
    active_url: '/customer_list', customer, addresses });
}

export async function customer_address_form(req, res) {
  const editing = req.path === '/edit_customer_address';
  const { id, customer_id } = req.body ?? {};
  let customer = null;
  let address = null;
  if (mongoose.isObjectIdOrHexString(customer_id)) {
    customer = await Customer.findById(customer_id).select('unique_id first_name last_name city_id country_id region_id').populate('city_id', 'name_en is_active').lean();
  }
  if (customer && editing && mongoose.isObjectIdOrHexString(id)) address = await CustomerAddress.findOne({ _id: id, customer_id: customer._id }).lean();
  if (!customer?.city_id || (editing && !address)) {
    return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Customer address not found.' });
  }
  const districts = await District.find({ city_id: customer.city_id._id, $or: [{ is_active: true }, { _id: address?.district_id ?? null }] }).select('name is_active').sort('name').lean();
  let title = `Add Address — ${customer.unique_id}`;
  if (address) title = `Edit Address — ${address.unique_id}`;
  return res.render('customer/customer_address_form', { title, active_url: '/customer_list', customer, address, districts, geography: await geography_options() });
}

export async function save_customer_address(req, res) {
  const body = req.body ?? {};
  const editing = req.path === '/update_customer_address';
  if (!mongoose.isObjectIdOrHexString(body.customer_id) || (editing && !mongoose.isObjectIdOrHexString(body.id))) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Customer address not found.' } });
  }
  const fields = {};
  const text = {};
  for (const [field, limit, required] of [
    ['address_name', 60, 'Enter an address name, for example Home.'], ['address', 300, 'Describe the address.'], ['landmark', 150],
    ['contact_name', 100], ['contact_phone', 30], ['delivery_instructions', 500],
  ]) {
    const value = body[field] ?? '';
    text[field] = '';
    if (typeof value !== 'string' || value.trim().length > limit) fields[field] = `Use up to ${limit} characters.`;
    else {
      text[field] = value.normalize('NFKC').trim();
      if (required && !text[field]) fields[field] = required;
    }
  }
  if (!mongoose.isObjectIdOrHexString(body.district_id)) fields.district_id = 'Choose a district.';
  const latitude = parse_coordinate(body.latitude, 90);
  const longitude = parse_coordinate(body.longitude, 180);
  let location = null;
  if (body.latitude || body.longitude) {
    if (latitude === null) fields.latitude = 'Enter a latitude from -90 to 90, or leave both fields empty.';
    if (longitude === null) fields.longitude = 'Enter a longitude from -180 to 180, or leave both fields empty.';
    location = { type: 'Point', coordinates: [longitude, latitude] };
  }
  for (const field of ['is_default', 'is_active']) if (typeof body[field] !== 'boolean') fields[field] = 'Choose yes or no.';
  if (body.is_default === true && body.is_active === false) fields.is_default = 'An inactive address cannot be the default.';
  if (Object.keys(fields).length) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields } });

  const counters = mongoose.connection.db.collection('counters');
  if (!editing) await counters.updateOne({ _id: 'customer_address' }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const customer = await Customer.findById(body.customer_id).select('city_id country_id region_id').session(session).lean();
      let before = null;
      if (customer && editing) before = await CustomerAddress.findOne({ _id: body.id, customer_id: customer._id }).session(session).lean();
      if (!customer || (editing && !before)) return { status: 404, code: 'NOT_FOUND', message: 'Customer address not found.' };
      for (const field of ['country_id', 'region_id', 'city_id']) {
        if (body[field] && String(body[field]) !== String(customer[field])) return { fields: { [field]: 'An address must be in the customer’s registered city.' } };
      }
      const city = await City.findById(customer.city_id).select('is_active').session(session).lean();
      if (!city || (!before && !city.is_active)) return { fields: { city_id: 'The customer’s city is not active.' } };
      const district = await District.findOne({ _id: body.district_id, city_id: city._id }).select('is_active').session(session).lean();
      if (!district || (!district.is_active && String(before?.district_id) !== String(district._id))) return { fields: { district_id: 'Choose an active district in the customer’s city.' } };
      let contact_phone = null;
      if (text.contact_phone) {
        const country = await Country.findById(customer.country_id).select('phone_code').session(session).lean();
        contact_phone = normalize_phone(text.contact_phone, country.phone_code)?.normalized_phone;
        if (!contact_phone) return { fields: { contact_phone: 'Enter a valid contact phone number.' } };
      }
      // Write to the city and customer so concurrent zone and default-address changes conflict with this one.
      await City.updateOne({ _id: city._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      await Customer.updateOne({ _id: customer._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      let zone = null;
      if (location) zone = await find_delivery_zone({ city_id: customer.city_id, longitude, latitude, session });

      const others = await CustomerAddress.find({ customer_id: customer._id, is_active: true, _id: { $ne: before?._id } })
        .select('is_default').sort({ created_at: 1, _id: 1 }).session(session).lean();
      const other_default = others.find((row) => row.is_default);
      let is_default = body.is_default;
      if (before?.is_default && body.is_active && !is_default) return { fields: { is_default: 'Set another address as the default instead.' } };
      if (body.is_active && !other_default) is_default = true;
      const audit = { admin_id: req.admin._id, admin_name: req.admin.name, target_type: 'customer_address', request_id: req.id, ...regional_fields(customer) };
      const logs = [];
      const values = {
        ...regional_fields(customer), city_id: customer.city_id, district_id: district._id, delivery_zone_id: zone?._id ?? null, address_name: text.address_name, address: text.address,
        landmark: text.landmark, location, contact_name: text.contact_name, contact_phone,
        delivery_instructions: text.delivery_instructions, is_default, is_active: body.is_active, updated_by: req.admin._id,
      };
      if (is_default && other_default) await CustomerAddress.updateOne({ _id: other_default._id }, { $set: { is_default: false } }, { session });
      let address = before;
      if (before) await CustomerAddress.updateOne({ _id: before._id }, { $set: values }, { session, runValidators: true });
      else {
        const counter = await counters.findOneAndUpdate({ _id: 'customer_address' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
        [address] = await CustomerAddress.create([{ ...values, unique_id: 'ADR-' + counter.sequence, customer_id: customer._id, created_by: req.admin._id }], { session });
      }
      let default_id = other_default?._id;
      if (is_default) default_id = address._id;
      if (before?.is_default && !is_default && others.length) {
        default_id = others[0]._id;
        await CustomerAddress.updateOne({ _id: default_id }, { $set: { is_default: true } }, { session });
      }

      const after = { unique_id: address.unique_id, customer_id: customer._id, district_id: district._id, is_default, is_active: body.is_active };
      if (!before) logs.push({ ...audit, action: 'customer_address_created', target_id: address._id, after });
      else {
        after.changed_fields = [];
        for (const field of ['address_name', 'address', 'landmark', 'location', 'contact_name', 'contact_phone', 'delivery_instructions']) {
          if (JSON.stringify(before[field]) !== JSON.stringify(values[field])) after.changed_fields.push(field);
        }
        logs.push({ ...audit, action: 'customer_address_updated', target_id: address._id, after,
          before: { unique_id: before.unique_id, customer_id: customer._id, district_id: before.district_id ?? null, is_default: before.is_default, is_active: before.is_active } });
        if (before.is_active !== body.is_active) {
          logs.push({ ...audit, action: 'customer_address_status_changed', target_id: address._id, before: { is_active: before.is_active }, after: { is_active: body.is_active } });
        }
      }
      let previous_default = other_default?._id;
      if (before?.is_default) previous_default = before._id;
      if (previous_default && String(previous_default) !== String(default_id)) {
        logs.push({ ...audit, action: 'default_customer_address_changed', target_id: default_id ?? previous_default,
          before: { default_address_id: previous_default }, after: { default_address_id: default_id ?? null } });
      }
      await ActivityLog.insertMany(logs, { session });
      return { id: address._id, unique_id: address.unique_id, city_id: customer.city_id };
    });
  } finally {
    await session.endSession();
  }
  if (result.fields) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the highlighted fields.', fields: result.fields } });
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  const saved = { district_id: new mongoose.Types.ObjectId(String(body.district_id)) };
  await add_address_routes(result.city_id, [saved]);
  const data = { id: result.id, unique_id: result.unique_id, is_delivery_available: saved.routes.length > 0 };
  if (!data.is_delivery_available) data.message = 'Delivery unavailable: no active delivery route reaches this district.';
  let status = 201;
  if (editing) status = 200;
  return res.status(status).json({ success: true, data });
}

export async function set_default_customer_address(req, res) {
  const { id, customer_id } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(customer_id)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid address.' } });
  }
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const locked = await Customer.updateOne({ _id: customer_id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      let address = null;
      if (locked.matchedCount) {
        address = await CustomerAddress.findOne({ _id: id, customer_id }).select('is_active is_default country_id region_id').session(session).lean();
      }
      if (!address) return { status: 404, code: 'NOT_FOUND', message: 'Customer address not found.' };
      if (!address.is_active) return { status: 400, code: 'ADDRESS_INACTIVE', message: 'An inactive address cannot be the default.' };
      if (address.is_default) return {};
      const previous = await CustomerAddress.findOneAndUpdate({ customer_id, is_default: true }, { $set: { is_default: false, updated_by: req.admin._id } }, { session })
        .select('_id').lean();
      await CustomerAddress.updateOne({ _id: id, customer_id }, { $set: { is_default: true, updated_by: req.admin._id } }, { session });
      await ActivityLog.create([{
        admin_id: req.admin._id, admin_name: req.admin.name, action: 'default_customer_address_changed', target_type: 'customer_address', target_id: id,
        before: { default_address_id: previous?._id ?? null }, after: { default_address_id: address._id }, request_id: req.id, ...regional_fields(address),
      }], { session });
      return {};
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  return res.json({ success: true, data: { id } });
}

export async function update_customer_address_status(req, res) {
  const { id, customer_id } = req.body ?? {};
  const value = String(req.body?.is_active);
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(customer_id) || !['true', 'false'].includes(value)) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid address and status.' } });
  }
  const is_active = value === 'true';
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const locked = await Customer.updateOne({ _id: customer_id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      let address = null;
      if (locked.matchedCount) {
        address = await CustomerAddress.findOne({ _id: id, customer_id }).select('is_active is_default country_id region_id').session(session).lean();
      }
      if (!address) return { status: 404, code: 'NOT_FOUND', message: 'Customer address not found.' };
      if (address.is_active === is_active) return { status: 409, code: 'ADDRESS_CHANGED', message: 'The address already has this status.' };
      const others = await CustomerAddress.find({ customer_id, is_active: true, _id: { $ne: address._id } }).select('is_default')
        .sort({ created_at: 1, _id: 1 }).session(session).lean();
      const is_default = is_active && !others.some((row) => row.is_default);
      await CustomerAddress.updateOne({ _id: id, customer_id }, { $set: { is_active, is_default, updated_by: req.admin._id } }, { session });
      const audit = { admin_id: req.admin._id, admin_name: req.admin.name, target_type: 'customer_address', request_id: req.id, ...regional_fields(address) };
      const logs = [{ ...audit, action: 'customer_address_status_changed', target_id: id, before: { is_active: address.is_active }, after: { is_active } }];
      // The oldest remaining active address replaces a deactivated default.
      if (address.is_default) {
        const next = others[0];
        if (next) await CustomerAddress.updateOne({ _id: next._id }, { $set: { is_default: true, updated_by: req.admin._id } }, { session });
        logs.push({ ...audit, action: 'default_customer_address_changed', target_id: next?._id ?? id,
          before: { default_address_id: address._id }, after: { default_address_id: next?._id ?? null } });
      }
      await ActivityLog.insertMany(logs, { session });
      return {};
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  return res.json({ success: true, data: { id, is_active } });
}
