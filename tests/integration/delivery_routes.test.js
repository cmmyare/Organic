// Day 11.1: districts, warehouse districts, delivery routes, and their regional and menu access rules.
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
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { District } from '../../shared/models/district.js';
import { Menu } from '../../shared/models/menu.js';
import { Region } from '../../shared/models/region.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { test_geography } from './geography_fixture.js';

const uri = new URL(process.env.TEST_MONGO_URI ?? get_config().MONGO_URI);
if (process.env.TEST_MONGO_URI) assert.match(uri.pathname, /_test$/);
uri.pathname = `/origin_routes_${randomUUID().slice(0, 8)}_test`;
const app = create_admin_app({ logger: create_logger({ name: 'route-test', level: 'silent' }), session_secret: 'x'.repeat(40), session_store: new session.MemoryStore() });
const password = 'route-test-password';
const list_urls = ['/district_list', '/delivery_route_list'];
const edit_urls = [...list_urls, '/add_district', '/edit_district', '/add_delivery_route', '/edit_delivery_route'];
const records = { districts: {} };

async function sign_in(name) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const _csrf = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ email: name + '@routes.example.test', password, _csrf }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, sidebar: dashboard.text, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, path, data) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(data);
}

function open(user, path, data) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, ...data });
}

function district_body(city, name, changes = {}) {
  return { city_id: String(city._id), name, is_active: true, ...changes };
}

function route_body(from, to, delivery_fee, changes = {}) {
  return { city_id: String(records.south_city._id), source_district_id: records.districts[from], destination_district_id: records.districts[to], delivery_fee, is_active: true, ...changes };
}

before(async () => {
  assert.match(uri.pathname, /^\/origin_routes_[a-f0-9]{8}_test$/);
  await mongoose.connect(uri.toString(), { autoIndex: false });
  await seed_master_data();
  await seed_menus();
  const scope = await test_geography();
  const central = await Region.create({ country_id: scope.country_id, unique_id: 'REG-CENTRAL', code: 'CENTRAL', name_en: 'Central', name_so: 'Bartamaha' });
  const grants = {};
  for (const menu of await Menu.find({ url: { $ne: null } }).lean()) grants[menu.url] = menu._id;
  const hash = createHash('md5').update(password).digest('hex');
  await Admin.create([
    { name: 'Owner', email_normalized: 'owner@routes.example.test', type: 0, can_view_all_regions: true, password: hash },
    { name: 'Central Admin', email_normalized: 'central@routes.example.test', type: 0, ...scope, region_id: central._id, password: hash },
    { name: 'Reader', email_normalized: 'reader@routes.example.test', type: 1, ...scope, password: hash, url_array: list_urls.map((url) => grants[url]) },
    { name: 'Editor', email_normalized: 'editor@routes.example.test', type: 1, ...scope, password: hash, url_array: edit_urls.map((url) => grants[url]) },
    { name: 'Outsider', email_normalized: 'outsider@routes.example.test', type: 1, ...scope, password: hash, url_array: [grants['/customer_list'], grants['/delivery_zone_list']] },
  ]);
  for (const role of ['owner', 'central', 'reader', 'editor', 'outsider']) records[role] = await sign_in(role);
  await City.updateOne({ code: 'MGQ' }, { $set: scope });
  records.south_city = await City.findOne({ code: 'MGQ' }).lean();
  records.central_city = await City.create({ ...scope, region_id: central._id, unique_id: 'CITY-GLK', name_en: 'Galkacyo', name_so: 'Gaalkacyo', code: 'GLK', timezone: 'Africa/Mogadishu' });
});

after(async () => {
  assert.match(mongoose.connection.db.databaseName, /^origin_routes_[a-f0-9]{8}_test$/);
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('districts belong to one city, have unique names there and are filtered by city', async () => {
  const { owner, south_city, central_city, districts } = records;
  for (const name of ['Hodan', ' Hawlwadaag ', 'Warta  Nabada', 'Wadajir', 'Dayniile']) {
    const response = await post(owner, '/save_district_details', district_body(south_city, name)).expect(201);
    districts[name.trim().replace(/\s+/g, ' ')] = response.body.data.id;
  }
  const hodan = await District.findById(districts.Hodan).lean();
  assert.deepEqual([hodan.unique_id, hodan.name, String(hodan.region_id), hodan.is_active], ['DST-1', 'Hodan', String(south_city.region_id), true]);
  assert.equal((await District.findById(districts['Warta Nabada']).lean()).unique_id, 'DST-3');
  const duplicate = await post(owner, '/save_district_details', district_body(south_city, 'hodan')).expect(409);
  assert.ok(duplicate.body.error.fields.name);
  const same_name = await post(owner, '/save_district_details', district_body(central_city, 'Hodan')).expect(201);
  records.foreign_district = same_name.body.data.id;
  for (const changes of [{ name: '' }, { name: 'x'.repeat(101) }, { name: { $gt: '' } }, { city_id: 'bad' }, { city_id: String(new mongoose.Types.ObjectId()) }, { is_active: 'yes' }]) {
    await post(owner, '/save_district_details', { ...district_body(south_city, 'Valid'), ...changes }).expect(400);
  }
  const races = await Promise.all([1, 2].map(() => post(owner, '/save_district_details', district_body(south_city, 'Kaxda'))));
  assert.deepEqual(races.map((row) => row.status).sort(), [201, 409]);
  await post(owner, '/update_district_details', { id: districts.Dayniile, name: 'Deyniile', is_active: true, city_id: String(central_city._id) }).expect(200);
  const renamed = await District.findById(districts.Dayniile).lean();
  assert.deepEqual([renamed.name, String(renamed.city_id)], ['Deyniile', String(south_city._id)], 'the city never changes');
  await post(owner, '/update_district_details', { id: districts.Dayniile, name: 'Hodan', is_active: true }).expect(409);

  const list = await owner.agent.get(`/district_list?city_id=${south_city._id}`).expect(200);
  assert.match(list.text, /6 records/);
  assert.match((await owner.agent.get('/district_list?q=hod&search_by=name')).text, /2 records/);
  assert.match((await owner.agent.get('/district_list?status=0')).text, /0 records/);
  await owner.agent.get('/add_district').expect(200);
  await open(owner, '/edit_district', { id: districts.Hodan }).expect(200).expect(/DST-1/);
});

test('a warehouse needs an active district of its own city', async () => {
  const { owner, south_city, districts, foreign_district } = records;
  const body = { name: 'Mogadishu Central Warehouse', city_id: String(south_city._id) };
  for (const district_id of [undefined, '', 'bad', foreign_district, String(new mongoose.Types.ObjectId())]) {
    const response = await post(owner, '/save_warehouse_details', { ...body, district_id }).expect(400);
    assert.deepEqual(Object.keys(response.body.error.fields), ['district_id']);
  }
  const created = await post(owner, '/save_warehouse_details', { ...body, district_id: districts.Hodan }).expect(201);
  const id = created.body.data.id;
  assert.equal(String((await Warehouse.findById(id).lean()).district_id), districts.Hodan);
  const form = await owner.agent.get('/add_warehouse').expect(200);
  assert.match(form.text, new RegExp(`value="${districts.Hodan}" data-parent-id="${south_city._id}"`));
  await owner.agent.get('/warehouse_list').expect(200).expect(/Hodan/);
  const edit = await open(owner, '/edit_warehouse', { id }).expect(200);
  for (const saved of [south_city.country_id, south_city.region_id, south_city._id, districts.Hodan]) assert.match(edit.text, new RegExp(`<option value="${saved}"[^>]*selected`));

  const old = await Warehouse.create({ name: 'Old Warehouse', code: 'OLD-1', city_id: south_city._id, country_id: south_city.country_id, region_id: south_city.region_id });
  await owner.agent.get('/warehouse_list').expect(/Not assigned/);
  await post(owner, '/update_warehouse_details', { id: String(old._id), ...body, name: 'Old Warehouse' }).expect(400);
  await post(owner, '/update_warehouse_details', { id: String(old._id), ...body, name: 'Old Warehouse', district_id: districts.Wadajir }).expect(200);
  await post(owner, '/update_warehouse_status', { id: String(old._id), is_active: false }).expect(200);
  records.warehouse_id = id;
});

test('routes are directional, unique per city and priced in integer cents', async () => {
  const { owner, south_city, districts, foreign_district } = records;
  const fees = [['Hodan', '0.50'], ['Hawlwadaag', '1.00'], ['Warta Nabada', '1.50'], ['Wadajir', '1.50'], ['Dayniile', '2.00']];
  for (const [to, fee] of fees) await post(owner, '/save_delivery_route', route_body('Hodan', to, fee)).expect(201);
  assert.deepEqual((await DeliveryRoute.find().sort('created_at').lean()).map((row) => [row.delivery_fee_cents, row.currency]), [50, 100, 150, 150, 200].map((cents) => [cents, 'USD']));
  const route = await DeliveryRoute.findOne({ destination_district_id: districts.Hawlwadaag }).lean();
  records.route = route;
  assert.equal(String(route.region_id), String(south_city.region_id));
  await post(owner, '/save_delivery_route', route_body('Hodan', 'Hawlwadaag', '9.00')).expect(409).expect(/already exists/);
  await post(owner, '/save_delivery_route', route_body('Hawlwadaag', 'Hodan', '1.20')).expect(201);
  assert.equal((await DeliveryRoute.findById(route._id).lean()).delivery_fee_cents, 100, 'the reverse route has its own price');
  for (const changes of [{ delivery_fee: '' }, { delivery_fee: '-1' }, { delivery_fee: '1.005' }, { delivery_fee: '1e3' }, { delivery_fee: '10000000' }, { is_active: 'on' },
    { source_district_id: '' }, { destination_district_id: foreign_district }, { source_district_id: String(new mongoose.Types.ObjectId()) }, { city_id: 'bad' }, { city_id: String(records.central_city._id) }]) {
    const response = await post(owner, '/save_delivery_route', { ...route_body('Wadajir', 'Hodan', '1.00'), ...changes });
    assert.equal(response.status, 400, JSON.stringify(changes));
  }
  assert.equal(await DeliveryRoute.countDocuments(), 6);

  await post(owner, '/update_delivery_route', { id: String(route._id), delivery_fee: '1.25', is_active: true, destination_district_id: districts.Dayniile }).expect(200);
  const updated = await DeliveryRoute.findById(route._id).lean();
  assert.deepEqual([updated.delivery_fee_cents, String(updated.destination_district_id)], [125, districts.Hawlwadaag], 'only the price and status change');
  const log = await ActivityLog.findOne({ action: 'delivery_route_updated', target_id: route._id }).lean();
  assert.deepEqual([log.before.delivery_fee_cents, log.after.delivery_fee_cents, log.after.source_district, log.admin_name], [100, 125, 'Hodan', 'Owner']);

  const list = await owner.agent.get(`/delivery_route_list?source_district_id=${districts.Hodan}`).expect(200);
  assert.match(list.text, /5 records/);
  assert.match(list.text, /\$1\.25/);
  assert.match((await owner.agent.get('/delivery_route_list?q=hawl&search_by=destination_district_id')).text, /1 record</);
  assert.match((await owner.agent.get('/delivery_route_list?q=nowhere')).text, /0 records/);
  await owner.agent.get('/add_delivery_route').expect(200);
  await open(owner, '/edit_delivery_route', { id: String(route._id) }).expect(200).expect(/value="1.25"/);
});

test('a district in use cannot be deactivated, and an inactive district accepts nothing new', async () => {
  const { owner, south_city, districts, route } = records;
  await post(owner, '/update_district_status', { id: districts.Hawlwadaag, is_active: false }).expect(409).expect(/DISTRICT_IN_USE/);
  await post(owner, '/update_district_details', { id: districts.Hodan, name: 'Hodan', is_active: false }).expect(409);
  for (const row of await DeliveryRoute.find({ $or: [{ source_district_id: districts.Hawlwadaag }, { destination_district_id: districts.Hawlwadaag }] }).lean()) {
    await post(owner, '/update_delivery_route_status', { id: String(row._id), is_active: false }).expect(200);
  }
  await post(owner, '/update_delivery_route_status', { id: String(route._id), is_active: false }).expect(409);
  await post(owner, '/update_district_status', { id: districts.Hawlwadaag, is_active: false }).expect(200);
  await post(owner, '/update_delivery_route_status', { id: String(route._id), is_active: true }).expect(409).expect(/DISTRICT_INACTIVE/);
  await post(owner, '/save_delivery_route', route_body('Wadajir', 'Hawlwadaag', '1.00')).expect(400);
  await post(owner, '/save_warehouse_details', { name: 'Late', city_id: String(south_city._id), district_id: districts.Hawlwadaag }).expect(400);
  assert.doesNotMatch((await owner.agent.get('/add_delivery_route')).text, /Hawlwadaag/);
  await post(owner, '/update_district_status', { id: districts.Hawlwadaag, is_active: true }).expect(200);
  await post(owner, '/update_delivery_route_status', { id: String(route._id), is_active: true }).expect(200);
  for (const action of ['district_created', 'district_updated', 'district_status_changed', 'delivery_route_created', 'delivery_route_status_changed']) {
    assert.ok(await ActivityLog.exists({ action, region_id: south_city.region_id }), action);
  }
});

test('regions and menu grants protect districts and routes', async () => {
  const { owner, central, reader, editor, outsider, south_city, central_city, districts, route } = records;
  const id = String(route._id);
  assert.match((await central.agent.get('/district_list')).text, /1 record</);
  assert.match((await central.agent.get('/delivery_route_list')).text, /0 records/);
  assert.match((await central.agent.get(`/district_list?city_id=${south_city._id}`)).text, /0 records/);
  await open(central, '/edit_district', { id: districts.Hodan }).expect(404);
  await open(central, '/edit_delivery_route', { id }).expect(404);
  await post(central, '/save_district_details', district_body(south_city, 'Forged')).expect(400);
  await post(central, '/update_district_details', { id: districts.Hodan, name: 'Forged', is_active: true }).expect(404);
  await post(central, '/update_district_status', { id: districts.Hodan, is_active: false }).expect(404);
  await post(central, '/save_delivery_route', route_body('Wadajir', 'Hodan', '1.00')).expect(400);
  await post(central, '/update_delivery_route', { id, delivery_fee: '9', is_active: true }).expect(404);
  await post(central, '/update_delivery_route_status', { id, is_active: false }).expect(404);
  await post(central, '/save_district_details', district_body(central_city, 'Israac')).expect(201);

  for (const path of list_urls) {
    assert.ok(reader.sidebar.includes(`href="${path}"`), path);
    const page = await reader.agent.get(path).expect(200);
    assert.doesNotMatch(page.text, /href="\/add_d|action="\/edit_d|js_post_action/);
    await outsider.agent.get(path).expect(403);
  }
  for (const path of ['/add_district', '/add_delivery_route']) {
    await reader.agent.get(path).expect(403);
    await editor.agent.get(path).expect(200);
  }
  for (const path of ['/save_district_details', '/update_district_details', '/update_district_status', '/save_delivery_route', '/update_delivery_route', '/update_delivery_route_status']) {
    await post(reader, path, {}).expect(403);
    assert.notEqual((await post(editor, path, {})).status, 403, path);
    await owner.agent.post(path).set('X-Requested-With', 'XMLHttpRequest').send({}).expect(403);
  }
  await request(app).get('/district_list').expect(302);
});

test('the zone page is hidden from the menu, still opens, and the seed keeps a later choice', async () => {
  const { outsider } = records;
  assert.equal(outsider.sidebar.includes('/delivery_zone_list'), false);
  await outsider.agent.get('/delivery_zone_list').expect(200);
  await Menu.updateOne({ url: '/delivery_zone_list' }, { $set: { is_hidden: false } });
  await seed_menus();
  assert.equal((await Menu.findOne({ url: '/delivery_zone_list' }).lean()).is_hidden, false);
  await Menu.deleteMany({ url: /district|delivery_route/ });
  assert.equal((await seed_menus()).created, 6);
  assert.equal((await Menu.findOne({ url: '/delivery_zone_list' }).lean()).is_hidden, true, 'an existing database hides it once');
});
