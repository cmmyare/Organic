// Day 10: city customer types, customers, delivery addresses, delivery zones and their regional access rules.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import session from 'express-session';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { get_config } from '../../shared/config/env.js';
import { create_logger } from '../../shared/config/logger.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { Admin } from '../../shared/models/admin.js';
import { City } from '../../shared/models/city.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { DeliveryZone } from '../../shared/models/delivery_zone.js';
import { Menu } from '../../shared/models/menu.js';
import { Region } from '../../shared/models/region.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { test_district, test_geography } from './geography_fixture.js';

const uri = new URL(process.env.TEST_MONGO_URI ?? get_config().MONGO_URI);
if (process.env.TEST_MONGO_URI) assert.match(uri.pathname, /_test$/);
uri.pathname = `/origin_customers_${randomUUID().slice(0, 8)}_test`;
const app = create_admin_app({ logger: create_logger({ name: 'customer-test', level: 'silent' }), session_secret: 'x'.repeat(40), session_store: new session.MemoryStore() });
const password = 'customer-test-password';
const view_urls = ['/customer_list', '/customer_details', '/customer_address_list', '/delivery_zone_list', '/delivery_zone_details'];
const edit_urls = [...view_urls, '/add_customer', '/edit_customer', '/add_customer_address', '/edit_customer_address', '/add_delivery_zone', '/edit_delivery_zone'];
const records = {};
let phone_number = 610000100;

async function sign_in(name) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const _csrf = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ email: name + '@customers.example.test', password, _csrf }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, sidebar: dashboard.text, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, path, data) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(data);
}

function open(user, path, data) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, ...data });
}

function city_body(city, changes = {}) {
  return { id: String(city._id), revision: city.procurement_revision, name_en: city.name_en, name_so: city.name_so, code: city.code, timezone: city.timezone, is_active: true, charges: [], ...changes };
}

function customer_body(site, type, changes = {}) {
  phone_number += 1;
  return { city_id: String(site.city._id), customer_type_id: String(site.types[type]._id), first_name: 'Test', last_name: 'Customer', phone: '0' + phone_number,
    email: '', preferred_language: 'so', is_active: true, notes: '', ...changes };
}

async function add_customer(site, type = 'Individual', changes = {}) {
  const response = await post(records.owner, '/save_customer_details', customer_body(site, type, changes)).expect(201);
  return Customer.findById(response.body.data.id).lean();
}

function address_body(customer, [latitude, longitude], changes = {}) {
  return { customer_id: String(customer._id), district_id: records.districts[customer.city_id], address_name: 'Home', address: 'Near the market', landmark: '', latitude: String(latitude), longitude: String(longitude),
    contact_name: '', contact_phone: '', delivery_instructions: '', is_default: false, is_active: true, ...changes };
}

async function add_address(customer, point, changes) {
  const response = await post(records.owner, '/save_customer_address', address_body(customer, point, changes)).expect(201);
  return CustomerAddress.findById(response.body.data.id).lean();
}

function box(west, south, east, north) {
  return { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] };
}

function zone_body(site, name, boundary, changes = {}) {
  return { city_id: String(site.city._id), name, description: '', boundary, delivery_fee: '1.00', minimum_order_amount: '5.00', is_free_delivery_enabled: true, free_delivery_minimum: '20.00', is_active: true, ...changes };
}

before(async () => {
  assert.match(uri.pathname, /^\/origin_customers_[a-f0-9]{8}_test$/);
  await mongoose.connect(uri.toString(), { autoIndex: false });
  await seed_master_data();
  await seed_menus();
  const scope = await test_geography();
  const central = await Region.create({ country_id: scope.country_id, unique_id: 'REG-CENTRAL', code: 'CENTRAL', name_en: 'Central', name_so: 'Bartamaha' });
  const grants = {};
  for (const menu of await Menu.find({ url: { $ne: null } }).lean()) grants[menu.url] = menu._id;
  const hash = createHash('md5').update(password).digest('hex');
  const reader = [];
  const editor = [];
  for (const url of view_urls) reader.push(grants[url]);
  for (const url of edit_urls) editor.push(grants[url]);
  await Admin.create([
    { name: 'Owner', email_normalized: 'owner@customers.example.test', type: 0, can_view_all_regions: true, password: hash },
    { name: 'South Admin', email_normalized: 'south@customers.example.test', type: 0, ...scope, password: hash },
    { name: 'Central Admin', email_normalized: 'central@customers.example.test', type: 0, ...scope, region_id: central._id, password: hash },
    { name: 'South Reader', email_normalized: 'reader@customers.example.test', type: 1, ...scope, password: hash, url_array: reader },
    { name: 'South Editor', email_normalized: 'editor@customers.example.test', type: 1, ...scope, password: hash, url_array: editor },
    { name: 'South Lister', email_normalized: 'lister@customers.example.test', type: 1, ...scope, password: hash, url_array: [grants['/customer_list']] },
  ]);
  for (const role of ['owner', 'south', 'central', 'reader', 'editor', 'lister']) records[role] = await sign_in(role);
  await City.updateOne({ code: 'MGQ' }, { $set: scope });
  const mogadishu = await City.findOne({ code: 'MGQ' }).lean();
  const galkacyo = await City.create({ ...scope, region_id: central._id, unique_id: 'CITY-GLK', name_en: 'Galkacyo', name_so: 'Gaalkacyo', code: 'GLK', timezone: 'Africa/Mogadishu' });
  records.mogadishu = { city: mogadishu, types: {} };
  records.galkacyo = { city: galkacyo.toObject(), types: {} };
  records.districts = { [mogadishu._id]: await test_district(mogadishu._id, 'Hodan'), [galkacyo._id]: await test_district(galkacyo._id, 'Garsoor') };
});

after(async () => {
  assert.match(mongoose.connection.db.databaseName, /^origin_customers_[a-f0-9]{8}_test$/);
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('new cities have no customer types, and Edit City saves several with stable IDs', async () => {
  const { owner, mogadishu, galkacyo } = records;
  assert.deepEqual(mogadishu.city.customer_types ?? [], []);
  const customer_types = [
    { name: ' Individual ', account_classification: 'PERSONAL', is_active: true }, { name: 'Hotel', account_classification: 'BUSINESS', is_active: true },
    { name: 'Restaurant', account_classification: 'BUSINESS', is_active: true }, { name: 'Supermarket', account_classification: 'BUSINESS', is_active: false },
  ];
  for (const rows of [
    [...customer_types, { name: 'HOTEL', account_classification: 'PERSONAL', is_active: true }], [{ name: 'Family', account_classification: 'OTHER', is_active: true }],
    [{ name: '', account_classification: 'PERSONAL', is_active: true }], [{ name: 'Family', account_classification: 'PERSONAL' }], 'Hotel',
    [{ _id: String(new mongoose.Types.ObjectId()), name: 'Family', account_classification: 'PERSONAL', is_active: true }],
  ]) await post(owner, '/update_city_details', city_body(mogadishu.city, { customer_types: rows })).expect(400);
  await post(owner, '/update_city_details', city_body(mogadishu.city, { customer_types, center_latitude: '2.0469', center_longitude: '45.3182' })).expect(200);
  let city = await City.findById(mogadishu.city._id).lean();
  assert.deepEqual(city.customer_types.map((type) => [type.name, type.account_classification, type.is_active]),
    [['Individual', 'PERSONAL', true], ['Hotel', 'BUSINESS', true], ['Restaurant', 'BUSINESS', true], ['Supermarket', 'BUSINESS', false]]);
  assert.deepEqual(city.center_location, { type: 'Point', coordinates: [45.3182, 2.0469] });
  const renamed = city.customer_types.map((type) => ({ ...type, name: type.name + ' Account' }));
  await post(owner, '/update_city_details', city_body(city, { customer_types: renamed })).expect(200);
  const saved = await City.findById(city._id).lean();
  assert.deepEqual(saved.customer_types.map((type) => String(type._id)), city.customer_types.map((type) => String(type._id)));
  assert.deepEqual(saved.center_location, city.center_location, 'omitted settings are unchanged');
  await post(owner, '/update_city_details', city_body(saved, { center_latitude: '2.0', center_longitude: '' })).expect(400);
  await post(owner, '/update_city_details', city_body(saved, { customer_types: city.customer_types })).expect(200);
  city = await City.findById(city._id).lean();
  assert.equal(await ActivityLog.countDocuments({ action: 'city_customer_types_updated', target_id: city._id }), 3);
  await post(owner, '/update_city_details', city_body(galkacyo.city, { customer_types: [{ name: 'Household', account_classification: 'PERSONAL', is_active: true }] })).expect(200);
  records.mogadishu.city = city;
  records.galkacyo.city = await City.findById(galkacyo.city._id).lean();
  for (const site of [records.mogadishu, records.galkacyo]) for (const type of site.city.customer_types) site.types[type.name] = type;
});

test('registration offers active types only and validates the type against the city', async () => {
  const { owner, south, mogadishu, galkacyo } = records;
  const form = await owner.agent.get('/add_customer').expect(200);
  for (const name of ['Individual', 'Hotel', 'Restaurant', 'Household']) assert.ok(form.text.includes(name));
  assert.equal(form.text.includes('Supermarket'), false);
  assert.equal((await south.agent.get('/add_customer')).text.includes('Household'), false);
  await post(owner, '/save_customer_details', customer_body(mogadishu, 'Supermarket', { business_name: 'Shop' })).expect(400);
  await post(owner, '/save_customer_details', { ...customer_body(mogadishu, 'Individual'), customer_type_id: String(galkacyo.types.Household._id) }).expect(400);
  await post(owner, '/save_customer_details', { ...customer_body(mogadishu, 'Individual'), region_id: String(galkacyo.city.region_id) }).expect(400);
  assert.equal(await Customer.countDocuments(), 0);
});

test('personal and business customers register with sequential IDs and unverified phones', async () => {
  const { owner, mogadishu } = records;
  const personal = await add_customer(mogadishu, 'Individual', { account_classification: 'BUSINESS', is_phone_verified: true, registration_source: 'APP', phone: '061 000 0050', email: 'A@Example.Test' });
  assert.equal(personal.unique_id, 'CUS-1');
  assert.equal(personal.account_classification, 'PERSONAL', 'the submitted classification is ignored');
  assert.equal(personal.business_details, null);
  assert.deepEqual([personal.normalized_phone, personal.phone_country_code, personal.is_phone_verified, personal.registration_source, personal.email],
    ['+252610000050', '+252', false, 'ADMIN', 'a@example.test']);
  assert.equal(String(personal.region_id), String(mogadishu.city.region_id));
  const missing = await post(owner, '/save_customer_details', customer_body(mogadishu, 'Hotel')).expect(400);
  assert.ok(missing.body.error.fields.business_name);
  const hotel = await add_customer(mogadishu, 'Hotel', { business_name: 'Demo Hotel', contact_phone: '0610000051' });
  assert.equal(hotel.unique_id, 'CUS-2');
  assert.equal(hotel.business_details.contact_phone, '+252610000051');
  assert.equal(Object.keys(hotel).some((field) => /credit|balance|contract|price/.test(field)), false);
  const batch = await Promise.all(Array.from({ length: 5 }, () => add_customer(mogadishu)));
  assert.deepEqual(batch.map((row) => row.unique_id).sort(), ['CUS-3', 'CUS-4', 'CUS-5', 'CUS-6', 'CUS-7']);
  records.personal = personal;
  records.hotel = hotel;
});

test('invalid customer fields are rejected', async () => {
  const { owner, mogadishu } = records;
  const total = await Customer.countDocuments();
  for (const changes of [{ first_name: '' }, { last_name: ' ' }, { first_name: { $gt: '' } }, { phone: '12' }, { phone: '+252999' }, { phone: 'abc' }, { email: 'bad' }, { preferred_language: 'fr' },
    { is_active: 'yes' }, { city_id: 'bad' }, { customer_type_id: 'bad' }, { notes: 'x'.repeat(1001) }]) {
    await post(owner, '/save_customer_details', customer_body(mogadishu, 'Individual', changes)).expect(400);
  }
  assert.equal(await Customer.countDocuments(), total);
});

test('one normalized phone belongs to one customer, and a conflict reveals nothing', async () => {
  const { central, galkacyo } = records;
  const response = await post(central, '/save_customer_details', customer_body(galkacyo, 'Household', { phone: '+252 61 000 0050' })).expect(409);
  assert.equal(response.body.error.code, 'REGISTRATION_CONFLICT');
  for (const secret of ['CUS-1', 'Test', 'Mogadishu', String(records.personal._id)]) assert.equal(JSON.stringify(response.body).includes(secret), false);
  const body = customer_body(galkacyo, 'Household');
  const statuses = (await Promise.all([post(central, '/save_customer_details', body), post(central, '/save_customer_details', body)])).map((row) => row.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  records.remote = await Customer.findOne({ city_id: galkacyo.city._id }).lean();
  assert.equal(await Customer.countDocuments({ city_id: galkacyo.city._id }), 1);
  const foreign = await add_customer(galkacyo, 'Household', { phone: '+254712345678' });
  assert.equal(foreign.phone_country_code, '+254');
});

test('used customer types can be disabled but not removed or reclassified', async () => {
  const { owner, mogadishu, personal } = records;
  const city = await City.findById(mogadishu.city._id).lean();
  const types = city.customer_types;
  const removed = await post(owner, '/update_city_details', city_body(city, { customer_types: types.slice(1) })).expect(409);
  assert.equal(removed.body.error.code, 'CUSTOMER_TYPE_IN_USE');
  await post(owner, '/update_city_details', city_body(city, { customer_types: [{ ...types[0], account_classification: 'BUSINESS' }, ...types.slice(1)] })).expect(409);
  await post(owner, '/update_city_details', city_body(city, { customer_types: [{ ...types[0], is_active: false }, ...types.slice(1)] })).expect(200);
  await post(owner, '/save_customer_details', customer_body(mogadishu, 'Individual')).expect(400);
  await post(owner, '/update_customer_details', { ...customer_body(mogadishu, 'Individual', { phone: personal.phone, first_name: 'Renamed' }), id: String(personal._id) }).expect(200);
  assert.equal((await Customer.findById(personal._id).lean()).first_name, 'Renamed');
  await post(owner, '/update_city_details', city_body(await City.findById(city._id).lean(), { customer_types: types })).expect(200);
  await post(owner, '/update_city_details', city_body(await City.findById(city._id).lean(), { customer_types: types.slice(0, 3) })).expect(200);
});

test('customer edits keep identity rules and never move a customer to another region', async () => {
  const { owner, mogadishu, galkacyo, personal, hotel } = records;
  const body = { ...customer_body(mogadishu, 'Individual', { phone: personal.phone }), id: String(personal._id) };
  const moved = await post(owner, '/update_customer_details', { ...body, city_id: String(galkacyo.city._id), customer_type_id: String(galkacyo.types.Household._id) }).expect(409);
  assert.equal(moved.body.error.code, 'REGION_LOCKED');
  await post(owner, '/update_customer_details', { ...body, phone: hotel.phone }).expect(409);
  await Customer.updateOne({ _id: personal._id }, { $set: { is_phone_verified: true } });
  await post(owner, '/update_customer_details', body).expect(200);
  assert.equal((await Customer.findById(personal._id).lean()).is_phone_verified, true);
  await post(owner, '/update_customer_details', { ...body, phone: '0610000052' }).expect(200);
  const saved = await Customer.findById(personal._id).lean();
  assert.deepEqual([saved.is_phone_verified, saved.unique_id, saved.registration_source], [false, 'CUS-1', 'ADMIN']);
  await post(owner, '/update_customer_status', { id: String(personal._id), is_active: false }).expect(200);
  await post(owner, '/update_customer_status', { id: String(personal._id), is_active: false }).expect(409);
  assert.equal((await Customer.findById(personal._id).lean()).is_active, false);
  await post(owner, '/update_customer_status', { id: String(personal._id), is_active: true }).expect(200);
});

test('delivery zones store normalized boundaries and prices, and reject invalid input', async () => {
  const { owner, mogadishu, galkacyo } = records;
  const area = box(45.3, 2.03, 45.32, 2.05);
  for (const changes of [{ delivery_fee: '-1' }, { delivery_fee: '1.005' }, { delivery_fee: '' }, { delivery_fee: '1e3' }, { delivery_fee: '10000000' }, { minimum_order_amount: '-5' }, { free_delivery_minimum: '' },
    { free_delivery_minimum: '4.99' }, { name: '' }, { boundary: null }, { boundary: { type: 'Polygon', coordinates: [area.coordinates[0].slice(0, 4)] } }, { boundary: box(45, 2, 47, 4) },
    { is_free_delivery_enabled: 'on' }, { city_id: 'bad' }, { region_id: String(galkacyo.city.region_id) }]) {
    await post(owner, '/save_delivery_zone', zone_body(mogadishu, 'Zone A', area, changes)).expect(400);
  }
  assert.equal(await DeliveryZone.countDocuments(), 0);
  const first = await post(owner, '/save_delivery_zone', zone_body(mogadishu, 'Zone A', { type: 'Polygon', coordinates: [area.coordinates[0].toReversed()] })).expect(201);
  const zone = await DeliveryZone.findById(first.body.data.id).lean();
  assert.deepEqual(zone.boundary, area);
  assert.deepEqual([zone.unique_id, zone.delivery_fee_cents, zone.minimum_order_amount_cents, zone.free_delivery_minimum_cents, zone.currency], ['DLZ-1', 100, 500, 2000, 'USD']);
  assert.equal(String(zone.region_id), String(mogadishu.city.region_id));
  const overlap = await post(owner, '/save_delivery_zone', zone_body(mogadishu, 'Zone B', box(45.31, 2.04, 45.33, 2.06))).expect(409);
  assert.equal(overlap.body.error.code, 'ZONE_OVERLAP');
  await post(owner, '/save_delivery_zone', zone_body(mogadishu, 'zone a', box(45.32, 2.03, 45.34, 2.05))).expect(409);
  const second = await post(owner, '/save_delivery_zone', zone_body(mogadishu, 'Zone B', box(45.32, 2.03, 45.34, 2.05),
    { delivery_fee: '2.50', is_free_delivery_enabled: false, free_delivery_minimum: '9' })).expect(201);
  records.zone_a = zone;
  records.zone_b = await DeliveryZone.findById(second.body.data.id).lean();
  assert.equal(records.zone_b.free_delivery_minimum_cents, null);
  const remote = await post(owner, '/save_delivery_zone', zone_body(galkacyo, 'Zone A', area, { delivery_fee: '3' })).expect(201);
  records.zone_c = await DeliveryZone.findById(remote.body.data.id).lean();
  const indexes = [...await DeliveryZone.collection.indexes(), ...await CustomerAddress.collection.indexes()];
  assert.equal(indexes.filter((index) => Object.values(index.key).includes('2dsphere')).length, 2);
});

test('concurrent overlapping zones cannot both become active', async () => {
  const { owner, mogadishu } = records;
  const responses = await Promise.all(['Race 1', 'Race 2'].map((name) => post(owner, '/save_delivery_zone', zone_body(mogadishu, name, box(45.36, 2.03, 45.38, 2.05)))));
  assert.deepEqual(responses.map((row) => row.status).sort(), [201, 409]);
  const winner = responses.find((row) => row.status === 201).body.data.id;
  await post(owner, '/update_delivery_zone_status', { id: winner, is_active: false }).expect(200);
});

test('location lookup detects zones, shared boundaries, coverage gaps and prices per city', async () => {
  const { owner, mogadishu, galkacyo, zone_a, zone_b, zone_c } = records;
  const lookup = async (site, latitude, longitude, subtotal) => (await post(owner, '/get_delivery_zone_by_location', { city_id: String(site.city._id), latitude, longitude, subtotal }).expect(200)).body.data;
  assert.equal((await lookup(mogadishu, '2.04', '45.31')).delivery_zone.unique_id, zone_a.unique_id);
  assert.equal((await lookup(mogadishu, '2.04', '45.33')).delivery_zone.unique_id, zone_b.unique_id);
  assert.equal((await lookup(mogadishu, '2.04', '45.32')).delivery_zone.unique_id, zone_a.unique_id, 'the older zone wins on a shared boundary');
  assert.equal((await lookup(galkacyo, '2.04', '45.31')).delivery_zone.unique_id, zone_c.unique_id);
  const outside = await lookup(mogadishu, '2.1', '45.31');
  assert.deepEqual([outside.is_delivery_available, outside.message], [false, 'Delivery is currently unavailable at this location.']);
  for (const [subtotal, met, free, fee] of [['3', false, false, 100], ['12', true, false, 100], ['20', true, true, 0], ['25', true, true, 0]]) {
    const { delivery_price } = await lookup(mogadishu, '2.04', '45.31', subtotal);
    assert.deepEqual([delivery_price.is_minimum_met, delivery_price.is_free_delivery, delivery_price.delivery_fee_cents], [met, free, fee]);
  }
  assert.equal((await lookup(mogadishu, '2.04', '45.33', '100')).delivery_price.delivery_fee_cents, 250);
  assert.equal((await lookup(galkacyo, '2.04', '45.31', '12')).delivery_price.delivery_fee_cents, 300);
  await post(owner, '/get_delivery_zone_by_location', { city_id: String(mogadishu.city._id), latitude: '91', longitude: '45' }).expect(400);
  await post(owner, '/get_delivery_zone_by_location', { city_id: String(mogadishu.city._id), latitude: '2', longitude: '45', subtotal: '-1' }).expect(400);
});

test('addresses store GeoJSON order, detect their zone and reject forged or invalid input', async () => {
  const { owner, personal, hotel, remote, zone_a, zone_b, galkacyo } = records;
  for (const changes of [{ latitude: '' }, { longitude: '181' }, { latitude: '-90.5' }, { latitude: 'NaN' }, { address_name: '' }, { address: '' }, { contact_phone: '12' }, { is_active: false, is_default: true },
    { city_id: String(galkacyo.city._id) }, { region_id: String(galkacyo.city.region_id) }, { is_default: 'yes' }]) {
    await post(owner, '/save_customer_address', address_body(personal, [2.04, 45.31], changes)).expect(400);
  }
  for (const district_id of ['', 'bad', String(new mongoose.Types.ObjectId()), records.districts[galkacyo.city._id]]) {
    const forged = await post(owner, '/save_customer_address', address_body(personal, [2.04, 45.31], { district_id })).expect(400);
    assert.ok(forged.body.error.fields.district_id);
  }
  assert.equal(await CustomerAddress.countDocuments(), 0);
  const home = await add_address(personal, [2.04, 45.31]);
  assert.deepEqual(home.location, { type: 'Point', coordinates: [45.31, 2.04] });
  assert.deepEqual([home.unique_id, home.is_default, String(home.delivery_zone_id), String(home.region_id)], ['ADR-1', true, String(zone_a._id), String(personal.region_id)]);
  const office = await add_address(personal, [2.04, 45.33], { address_name: 'Office', contact_name: 'Relative', contact_phone: '0610000060' });
  assert.deepEqual([office.is_default, String(office.delivery_zone_id), office.contact_phone], [false, String(zone_b._id), '+252610000060']);
  const outside = await post(owner, '/save_customer_address', address_body(hotel, [2.1, 45.31], { address_name: 'Branch' })).expect(201);
  assert.equal(outside.body.data.is_delivery_available, false);
  assert.match(outside.body.data.message, /Delivery unavailable/);
  assert.equal((await CustomerAddress.findById(outside.body.data.id).lean()).delivery_zone_id, null);
  const page = await open(owner, '/customer_address_list', { id: String(hotel._id) }).expect(200);
  assert.match(page.text, /Hodan/);
  assert.match(page.text, /Delivery unavailable/);
  await post(owner, '/update_customer_address', { ...address_body(hotel, [2.04, 45.31]), id: String(home._id) }).expect(404);
  await open(owner, '/edit_customer_address', { id: String(home._id), customer_id: String(hotel._id) }).expect(404);
  await post(owner, '/set_default_customer_address', { id: String(office._id), customer_id: String(hotel._id) }).expect(404);
  await post(owner, '/update_customer_address_status', { id: String(office._id), customer_id: String(hotel._id), is_active: false }).expect(404);
  records.remote_address = await add_address(remote, [2.04, 45.31]);
  records.home = home;
  records.office = office;
  await post(owner, '/update_customer_address', { ...address_body(personal, [2.1, 45.31], { is_default: true }), id: String(home._id) }).expect(200);
  assert.equal((await CustomerAddress.findById(home._id).lean()).delivery_zone_id, null);
  await post(owner, '/update_customer_address', { ...address_body(personal, [2.04, 45.31], { is_default: true }), id: String(home._id) }).expect(200);
  assert.equal(String((await CustomerAddress.findById(home._id).lean()).delivery_zone_id), String(zone_a._id));
});

test('an address needs no coordinates, and an old address must get a district when it is edited', async () => {
  const { owner, mogadishu, zone_a } = records;
  const customer = await add_customer(mogadishu, 'Individual', { preferred_language: undefined, email: undefined, notes: undefined });
  assert.equal(customer.preferred_language, 'so');
  const plain = { customer_id: String(customer._id), district_id: records.districts[mogadishu.city._id], address_name: 'Home', address: 'Behind the school', is_default: true, is_active: true };
  const saved = await post(owner, '/save_customer_address', plain).expect(201);
  let address = await CustomerAddress.findById(saved.body.data.id).lean();
  assert.deepEqual([address.location, address.delivery_zone_id, String(address.district_id)], [null, null, plain.district_id]);
  await post(owner, '/save_customer_address', { ...plain, latitude: '2.04', longitude: '' }).expect(400);
  const form = await open(owner, '/add_customer_address', { customer_id: String(customer._id) }).expect(200);
  assert.match(form.text, /Hodan/);
  assert.doesNotMatch(form.text, /Garsoor|origin_map/);
  await post(owner, '/update_delivery_zone_status', { id: String(zone_a._id), is_active: false }).expect(200);
  await post(owner, '/update_delivery_zone_status', { id: String(zone_a._id), is_active: true }).expect(200);

  await CustomerAddress.updateOne({ _id: address._id }, { $set: { district_id: null } });
  await open(owner, '/customer_address_list', { id: String(customer._id) }).expect(200).expect(/Not assigned/);
  await post(owner, '/update_customer_address', { ...plain, district_id: '', id: String(address._id) }).expect(400);
  await post(owner, '/update_customer_address', { ...plain, id: String(address._id) }).expect(200);
  address = await CustomerAddress.findById(address._id).lean();
  assert.equal(String(address.district_id), plain.district_id);
});

test('exactly one active default remains through switches, deactivation and races', async () => {
  const { owner, personal, home, office } = records;
  const defaults = async () => (await CustomerAddress.find({ customer_id: personal._id, is_default: true }).lean()).map((row) => String(row._id));
  const owned = (address, changes = {}) => ({ id: String(address._id), customer_id: String(personal._id), ...changes });
  await post(owner, '/set_default_customer_address', owned(office)).expect(200);
  assert.deepEqual(await defaults(), [String(office._id)]);
  await post(owner, '/update_customer_address', { ...address_body(personal, [2.04, 45.33], { address_name: 'Office' }), id: String(office._id) }).expect(400);
  await post(owner, '/update_customer_address_status', owned(office, { is_active: false })).expect(200);
  assert.deepEqual(await defaults(), [String(home._id)], 'the oldest active address becomes the default');
  await post(owner, '/set_default_customer_address', owned(office)).expect(400);
  await post(owner, '/update_customer_address_status', owned(office, { is_active: true })).expect(200);
  assert.deepEqual(await defaults(), [String(home._id)]);
  const third = await add_address(personal, [2.045, 45.31], { address_name: 'Family', is_default: true });
  assert.deepEqual(await defaults(), [String(third._id)]);
  const responses = await Promise.all([home, office, third, home, office].map((address) => post(owner, '/set_default_customer_address', owned(address))));
  assert.ok(responses.every((row) => row.status === 200));
  assert.equal((await defaults()).length, 1);
  await assert.rejects(CustomerAddress.updateMany({ customer_id: personal._id }, { $set: { is_default: true } }), { code: 11000 });
  assert.equal((await defaults()).length, 1);
  const racer = await add_customer(records.mogadishu);
  const first = await Promise.all([1, 2, 3].map((number) => post(owner, '/save_customer_address', address_body(racer, [2.04, 45.31], { address_name: 'Race ' + number, is_default: true }))));
  assert.ok(first.every((row) => row.status === 201));
  assert.equal(await CustomerAddress.countDocuments({ customer_id: racer._id, is_default: true }), 1);
  const only = await add_customer(records.mogadishu);
  const single = await add_address(only, [2.04, 45.31]);
  await post(owner, '/update_customer_address_status', { id: String(single._id), customer_id: String(only._id), is_active: false }).expect(200);
  assert.equal(await CustomerAddress.countDocuments({ customer_id: only._id, is_default: true }), 0);
});

test('zone status and coverage changes update address eligibility without deleting addresses', async () => {
  const { owner, mogadishu, zone_a, office, home } = records;
  const total = await CustomerAddress.countDocuments();
  await post(owner, '/update_delivery_zone_status', { id: String(zone_a._id), is_active: false }).expect(200);
  assert.equal((await CustomerAddress.findById(home._id).lean()).delivery_zone_id, null);
  const lookup = await post(owner, '/get_delivery_zone_by_location', { city_id: String(mogadishu.city._id), latitude: '2.04', longitude: '45.31' }).expect(200);
  assert.equal(lookup.body.data.is_delivery_available, false);
  await post(owner, '/update_delivery_zone_status', { id: String(zone_a._id), is_active: true }).expect(200);
  assert.equal(String((await CustomerAddress.findById(home._id).lean()).delivery_zone_id), String(zone_a._id));
  const smaller = zone_body(mogadishu, 'Zone A', box(45.3, 2.03, 45.305, 2.05), { delivery_fee: '1.50', id: String(zone_a._id) });
  await post(owner, '/update_delivery_zone', smaller).expect(200);
  assert.equal((await CustomerAddress.findById(home._id).lean()).delivery_zone_id, null);
  await post(owner, '/update_delivery_zone', { ...smaller, boundary: box(45.3, 2.03, 45.33, 2.05) }).expect(409);
  await post(owner, '/update_delivery_zone', { ...smaller, boundary: zone_a.boundary, delivery_fee: '1.00' }).expect(200);
  assert.equal(String((await CustomerAddress.findById(home._id).lean()).delivery_zone_id), String(zone_a._id));
  assert.equal(String((await CustomerAddress.findById(office._id).lean()).delivery_zone_id), String(records.zone_b._id));
  assert.equal(await CustomerAddress.countDocuments(), total);
  for (const action of ['delivery_zone_created', 'delivery_zone_updated', 'delivery_fee_changed', 'delivery_coverage_changed', 'delivery_zone_status_changed']) {
    assert.ok(await ActivityLog.exists({ action, target_id: zone_a._id }), action);
  }
});

test('a customer with addresses keeps its city', async () => {
  const { owner, mogadishu, personal } = records;
  const second = await City.create({ country_id: mogadishu.city.country_id, region_id: mogadishu.city.region_id, unique_id: 'CITY-AFG', name_en: 'Afgooye', name_so: 'Afgooye', code: 'AFG',
    timezone: 'Africa/Mogadishu', customer_types: [{ name: 'Individual', account_classification: 'PERSONAL' }] });
  const site = { city: second.toObject(), types: { Individual: second.customer_types[0] } };
  const response = await post(owner, '/update_customer_details', { ...customer_body(site, 'Individual', { phone: '0610000052' }), id: String(personal._id) }).expect(409);
  assert.equal(response.body.error.code, 'CITY_LOCKED');
  const free = await add_customer(mogadishu);
  await post(owner, '/update_customer_details', { ...customer_body(site, 'Individual', { phone: free.phone }), id: String(free._id) }).expect(200);
  assert.equal(String((await Customer.findById(free._id).lean()).city_id), String(second._id));
});

test('regional administrators cannot read or change another region', async () => {
  const { central, south, owner, personal, remote, home, remote_address, zone_a, zone_c, mogadishu, galkacyo } = records;
  const list = await central.agent.get('/customer_list').expect(200);
  assert.ok(list.text.includes(remote.unique_id));
  assert.equal(list.text.includes('Mogadishu'), false);
  const south_total = await Customer.countDocuments({ region_id: personal.region_id });
  assert.match((await south.agent.get('/customer_list')).text, new RegExp(`${south_total} records`));
  assert.match((await owner.agent.get('/customer_list')).text, new RegExp(`${await Customer.countDocuments()} records`));
  assert.match((await open(central, '/customer_list', { q: '610000052' })).text, /0 records/);
  assert.match((await open(central, '/customer_list', { region_id: String(personal.region_id) })).text, /0 records/);
  for (const path of ['/customer_details', '/edit_customer', '/customer_address_list']) await open(central, path, { id: String(personal._id) }).expect(404);
  await open(central, '/add_customer_address', { customer_id: String(personal._id) }).expect(404);
  await open(central, '/edit_customer_address', { id: String(home._id), customer_id: String(personal._id) }).expect(404);
  for (const path of ['/edit_delivery_zone', '/delivery_zone_details']) await open(central, path, { id: String(zone_a._id) }).expect(404);
  assert.equal((await central.agent.get('/delivery_zone_list')).text.includes(zone_a.unique_id + '<'), false);
  const denied = [
    ['/save_customer_details', customer_body(mogadishu, 'Individual'), 400], ['/update_customer_details', { ...customer_body(galkacyo, 'Household'), id: String(personal._id) }, 404],
    ['/update_customer_status', { id: String(personal._id), is_active: false }, 409], ['/save_customer_address', address_body(personal, [2.04, 45.31]), 404],
    ['/update_customer_address', { ...address_body(personal, [2.04, 45.31]), id: String(home._id) }, 404], ['/update_customer_address', { ...address_body(remote, [2.04, 45.31]), id: String(home._id) }, 404],
    ['/set_default_customer_address', { id: String(home._id), customer_id: String(personal._id) }, 404], ['/update_customer_address_status', { id: String(home._id), customer_id: String(personal._id), is_active: false }, 404],
    ['/save_delivery_zone', zone_body(mogadishu, 'Forged', box(45.4, 2, 45.41, 2.01)), 400], ['/update_delivery_zone', { ...zone_body(mogadishu, 'Forged', zone_a.boundary), id: String(zone_a._id) }, 404],
    ['/update_delivery_zone_status', { id: String(zone_a._id), is_active: false }, 404], ['/get_city_delivery_zones', { city_id: String(mogadishu.city._id) }, 404],
    ['/get_delivery_zone_by_location', { city_id: String(mogadishu.city._id), latitude: '2.04', longitude: '45.31' }, 404],
  ];
  const before_state = JSON.stringify([await Customer.findById(personal._id).lean(), await CustomerAddress.findById(home._id).lean(), await DeliveryZone.findById(zone_a._id).lean()]);
  for (const [path, body, status] of denied) assert.equal((await post(central, path, body)).status, status, path);
  assert.equal(JSON.stringify([await Customer.findById(personal._id).lean(), await CustomerAddress.findById(home._id).lean(), await DeliveryZone.findById(zone_a._id).lean()]), before_state);
  await open(central, '/customer_details', { id: String(remote._id) }).expect(200);
  await open(south, '/customer_details', { id: String(remote._id) }).expect(404);
  await open(central, '/edit_customer_address', { id: String(remote_address._id), customer_id: String(remote._id) }).expect(200);
  await open(central, '/delivery_zone_details', { id: String(zone_c._id) }).expect(200);
});

test('sub admins need each grant, and every write needs a session and CSRF token', async () => {
  const { reader, editor, lister, owner, personal, home, zone_a, mogadishu } = records;
  assert.ok(reader.sidebar.includes('href="/customer_list"'));
  assert.equal(reader.sidebar.includes('href="/delivery_zone_list"'), false, 'the zone page left the menu');
  await lister.agent.get('/customer_list').expect(200);
  await lister.agent.get('/delivery_zone_list').expect(403);
  await open(lister, '/customer_details', { id: String(personal._id) }).expect(403);
  const list = await reader.agent.get('/customer_list').expect(200);
  for (const hidden of ['/add_customer', '/edit_customer', '/update_customer_status']) assert.equal(list.text.includes(hidden + '"'), false, hidden);
  for (const [path, id] of [['/customer_details', personal._id], ['/customer_address_list', personal._id], ['/delivery_zone_details', zone_a._id]]) await open(reader, path, { id: String(id) }).expect(200);
  for (const path of ['/add_customer', '/add_delivery_zone']) await reader.agent.get(path).expect(403);
  const writes = ['/save_customer_details', '/update_customer_details', '/update_customer_status', '/save_customer_address', '/update_customer_address', '/set_default_customer_address',
    '/update_customer_address_status', '/save_delivery_zone', '/update_delivery_zone', '/update_delivery_zone_status'];
  for (const path of writes) {
    await post(reader, path, {}).expect(403);
    await owner.agent.post(path).set('X-Requested-With', 'XMLHttpRequest').send({}).expect(403);
  }
  for (const path of ['/get_city_delivery_zones', '/get_delivery_zone_by_location']) await post(lister, path, { city_id: String(mogadishu.city._id) }).expect(403);
  await request(app).get('/customer_list').expect(302).expect('Location', '/login');
  await post(editor, '/save_customer_details', customer_body(mogadishu, 'Individual')).expect(201);
  await post(editor, '/set_default_customer_address', { id: String(home._id), customer_id: String(personal._id) }).expect(200);
  await editor.agent.get('/add_delivery_zone').expect(200);
});

test('lists filter, search and paginate on the server', async () => {
  const { owner, mogadishu, hotel, zone_a } = records;
  const missing = 21 - await Customer.countDocuments({ city_id: mogadishu.city._id });
  for (let index = 0; index < missing; index += 1) await add_customer(mogadishu);
  const city_id = String(mogadishu.city._id);
  const total = await Customer.countDocuments({ city_id });
  const second = await open(owner, '/customer_list', { city_id, page: '2' }).expect(200);
  assert.match(second.text, new RegExp(`${total} records`));
  assert.equal(second.text.match(/CUS-\d+/g).length, total - 20);
  assert.match(second.text, new RegExp(`value="${city_id}"[^>]*selected`));
  const business = await open(owner, '/customer_list', { q: 'demo hotel', search_by: 'business_name' }).expect(200);
  assert.match(business.text, /1 record</);
  assert.ok(business.text.includes(hotel.unique_id));
  assert.ok((await open(owner, '/customer_list', { q: hotel.unique_id, search_by: 'unique_id' })).text.includes('Demo Hotel'));
  assert.match((await open(owner, '/customer_list', { q: '061 000 0052', search_by: 'phone' })).text, /1 record</);
  assert.match((await open(owner, '/customer_list', { q: 'Test Customer', search_by: 'name', account_classification: 'BUSINESS' })).text, /1 record</);
  assert.match((await open(owner, '/customer_list', { registration_source: 'APP' })).text, /0 records/);
  assert.match((await open(owner, '/customer_list', { to_date: '2020-01-01' })).text, /0 records/);
  assert.match((await owner.agent.get('/delivery_zone_list?free_delivery=0')).text, /1 record</);
  assert.match((await owner.agent.get(`/delivery_zone_list?status=1&q=${zone_a.unique_id}&search_by=unique_id`)).text, /1 record</);
  assert.match((await owner.agent.get('/delivery_zone_list?status=0')).text, /1 record</);
});

test('audit entries mask personal data and carry the region', async () => {
  const { personal } = records;
  for (const action of ['customer_created', 'customer_updated', 'customer_status_changed', 'customer_address_created', 'customer_address_updated', 'default_customer_address_changed', 'customer_address_status_changed']) {
    assert.ok(await ActivityLog.exists({ action, region_id: personal.region_id, admin_id: { $ne: null } }), action);
  }
  const logs = await ActivityLog.find({ target_type: { $in: ['customer', 'customer_address'] } }).lean();
  const text = JSON.stringify(logs);
  for (const secret of ['+2526100000', 'Near the market', 'Demo Hotel', 'Relative', 'a@example.test', '45.31']) assert.equal(text.includes(secret), false, secret);
});
