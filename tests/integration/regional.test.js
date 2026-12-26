import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import session from 'express-session';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { get_config } from '../../shared/config/env.js';
import { create_logger } from '../../shared/config/logger.js';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { City } from '../../shared/models/city.js';
import { Category } from '../../shared/models/category.js';
import { Product } from '../../shared/models/product.js';
import { Unit } from '../../shared/models/unit.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { test_district } from './geography_fixture.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';

const test_uri = new URL(process.env.TEST_MONGO_URI ?? get_config().MONGO_URI);
if (!process.env.TEST_MONGO_URI) test_uri.pathname = '/organic_test';
assert.match(test_uri.pathname, /_test$/);
test_uri.pathname = test_uri.pathname.replace(/_test$/, '_geography_test');
const app = create_admin_app({ logger: create_logger({ name: 'regional-test', level: 'silent' }),
  session_secret: 'x'.repeat(40), session_store: new session.MemoryStore() });
const password = 'regional-test-password';
const records = {};
let owner;
let clerk;
let reader;
let west;

async function sign_in(email) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const token = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ email, password, _csrf: token }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, path, data) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(data);
}

function open(user, path, id) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, id: String(id) });
}

async function create(user, path, data) {
  const res = await post(user, path, data);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id;
}

async function make_city(user, scope, names, code) {
  return create(user, '/save_city_details', {
    ...scope, name_en: names, name_so: names + ' SO', code, timezone: 'Africa/Mogadishu',
    is_active: true, charges: [], storage_types: [{ name: 'Primary Storage', is_active: true }],
  });
}

async function make_operations(scope, label, code) {
  const city_id = await make_city(owner, scope, label + ' City', code);
  const city = await City.findById(city_id).lean();
  const warehouse_id = await create(owner, '/save_warehouse_details', { city_id, district_id: await test_district(city_id), name: label + ' Warehouse' });
  const zone_id = await create(owner, '/save_storage_zone_details', {
    warehouse_id, name: label + ' Zone', storage_type_id: city.storage_types[0]._id,
  });
  const supplier_id = await create(owner, '/save_supplier_details', {
    name: label + ' Supplier', contact_name: 'Supplier Contact', location: 'Farm', phone: '+254700000000', supplier_type: 0, is_active: true, city_ids: [city_id],
  });
  return { ...scope, city_id, warehouse_id, zone_id, supplier_id };
}

function order_input(site, notes) {
  return { city_id: site.city_id, warehouse_id: site.warehouse_id, supplier_id: site.supplier_id, procurement_revision: 0, notes, intent: 'confirm',
    purchase_date: '2025-01-01', charges: [], items: [
      { product_id: records.product, purchase_unit_id: records.unit, quantity: '5', unit_cost: '6.00' },
    ] };
}

async function receive(user, site, id) {
  const order = await PurchaseOrder.findById(id).lean();
  return create(user, '/confirm_stock_receiving', {
    id, revision: order.revision, idempotency_key: randomUUID(), received_at: '2025-01-03T10:30',
    items: [{ purchase_order_item_id: order.items[0]._id, received_purchase_quantity: '5', actual_quantity: '5',
      accepted_quantity: '5', accepted_storage_zone_id: site.zone_id }],
  });
}

before(async () => {
  await mongoose.connect(test_uri.toString(), { autoIndex: false });
  for (const name of ['countries', 'regions', 'admins', 'menus', 'cities', 'warehouses', 'storage_zones', 'suppliers', 'products',
    'product_prices', 'purchase_orders', 'stock_receipts', 'inventory_batches', 'stock_movements', 'activity_logs', 'counters']) {
    await mongoose.connection.db.collection(name).deleteMany({});
  }
  await seed_master_data();
  await seed_menus();
  const hash = createHash('md5').update(password).digest('hex');
  const admin = await Admin.create({ name: 'Global Owner', type: 0, can_view_all_regions: true, email_normalized: 'regional-owner@example.test', password: hash });
  records.owner = String(admin._id);
  owner = await sign_in(admin.email_normalized);
  for (const [key, country_code, name] of [['east', 'KE', 'East Orchard'], ['west', 'ET', 'West Valley']]) {
    const country_id = await create(owner, '/save_country_details', { name_en: name + ' Country', name_so: name + ' Dal',
      country_code, phone_code: '+254', currency: 'USD', timezone: 'Africa/Mogadishu', is_active: true });
    const region_id = await create(owner, '/save_region_details', {
      country_id, code: 'OPS', name_en: name + ' Region', name_so: name + ' Gobol', is_active: true,
    });
    records[key] = await make_operations({ country_id, region_id }, name, key.toUpperCase());
  }
  records.east_other_city = await make_city(owner, records.east, 'East Second', 'ESC');
  const menus = await Menu.find({ url: { $in: ['/city_list', '/purchase_order_list', '/stock_overview'] } }).select('_id').lean();
  for (const [key, type, scope] of [['clerk', 0, records.east], ['reader', 1, records.east], ['west', 0, records.west]]) {
    const email = key + '@regions.example.test';
    const id = await create(owner, '/save_admin_details', { ...scope, type, name: key, email, password, can_view_all_regions: false, menu_ids: menus.map(menu => menu._id) });
    records[key + '_admin'] = id;
    const user = await sign_in(email);
    if (key === 'clerk') clerk = user;
    if (key === 'reader') reader = user;
    if (key === 'west') west = user;
  }
  const category = await Category.findOne({}).lean();
  const unit = await Unit.findOne({ code: 'PCS' }).lean();
  records.unit = String(unit._id);
  records.product = String((await Product.create({ name_en: 'Shared Test Fruit', name_so: 'Miro', sku: 'GEO-FRUITS',
    category_id: category._id, selling_unit_id: unit._id, minimum_qty_base: 1, increment_qty_base: 1 }))._id);
});

after(async () => {
  await mongoose.disconnect();
});

test('geography definitions, regional admin forms and parent pairing are protected', async () => {
  await owner.agent.get('/country_list').expect(200).expect(/CTR-1/).expect(/CTR-2/);
  await owner.agent.get('/region_list').expect(200).expect(/REG-1/).expect(/REG-2/);
  await clerk.agent.get('/region_list').expect(200)
    .expect(res => assert.doesNotMatch(res.text, /West Valley/));
  await open(clerk, '/region_details', records.west.region_id).expect(404);
  await clerk.agent.get('/add_country').expect(403);
  await post(clerk, '/save_region_details', { country_id: records.east.country_id }).expect(403);
  await post(owner, '/update_country_status', { id: records.east.country_id, is_active: false }).expect(409);
  await post(owner, '/update_region_status', { id: records.east.region_id, is_active: false }).expect(409);
  await clerk.agent.get('/city_list').expect(200).expect(/East Second/)
    .expect(res => assert.doesNotMatch(res.text, /West Valley/));
  await clerk.agent.get('/city_list').query({ region_id: records.west.region_id }).expect(200).expect(/0 records/);
  await open(clerk, '/edit_city', records.west.city_id).expect(404);
  await post(clerk, '/save_city_details', { ...records.west, name_en: 'Forged', name_so: 'Forged', timezone: 'Africa/Mogadishu', code: 'FOR', is_active: true, charges: [] }).expect(400);
  const own_city = await make_city(clerk, {}, 'Regional Creation', 'RCC');
  assert.equal(String((await City.findById(own_city).lean()).region_id), records.east.region_id);
  await post(owner, '/save_city_details', { country_id: records.west.country_id, region_id: records.east.region_id, name_en: 'Forged',
    name_so: 'Forged', timezone: 'Africa/Mogadishu', code: 'FOR', is_active: true, charges: [] }).expect(400);
  await post(clerk, '/save_warehouse_details', { city_id: records.west.city_id, name: 'Forged' }).expect(400);
  await clerk.agent.get('/get_storage_types').query({ warehouse_id: records.west.warehouse_id }).expect(404);
  await clerk.agent.get('/product_list').expect(200).expect(/Shared Test Fruit/);
  await clerk.agent.get('/add_product').expect(403);
  await post(clerk, '/update_product_status', { id: records.product, is_active: false }).expect(403);
  await post(clerk, '/save_product_price', { product_id: records.product, city_id: records.west.city_id, retail_price: '1', change_reason: 'Test' }).expect(400);
  await post(clerk, '/save_product_price', { product_id: records.product, city_id: records.east.city_id, retail_price: '1', change_reason: 'Test' }).expect(201);
  await west.agent.get('/product_price_history').expect(200).expect(/0 records/);
});

test('orders, receiving, regional queries and aggregates enforce a consistent scope', async () => {
  const east = records.east;
  const west_site = records.west;
  const east_order = await create(clerk, '/save_purchase_order', { ...order_input(east, 'Eastern order'), region_id: west_site.region_id });
  const west_order = await create(owner, '/save_purchase_order', order_input(west_site, 'Western private order'));
  const east_saved = await PurchaseOrder.findById(east_order).lean();
  assert.equal(String(east_saved.region_id), east.region_id);
  assert.equal(east_saved.total_amount_cents, 3000);
  await post(clerk, '/save_purchase_order', { ...order_input(east), warehouse_id: west_site.warehouse_id }).expect(400);
  await open(clerk, '/purchase_order_details', west_order).expect(404);
  await open(clerk, '/receive_stock', west_order).expect(404);
  await post(clerk, '/cancel_purchase_order', { id: west_order, revision: 0, reason: 'Forbidden' }).expect(409);
  const east_receipt = await receive(clerk, east, east_order);
  const west_receipt = await receive(west, west_site, west_order);
  assert.equal(String((await StockReceipt.findById(east_receipt)).region_id), east.region_id);
  assert.equal(String((await StockMovement.findOne({ reference_id: east_receipt })).region_id), east.region_id);
  const west_batch = await InventoryBatch.findOne({ stock_receipt_id: west_receipt }).lean();
  await open(clerk, '/stock_receipt_details', west_receipt).expect(404);
  await open(clerk, '/inventory_batch_details', west_batch._id).expect(404);
  for (const path of ['/purchase_order_list', '/stock_receipt_list', '/inventory_batch_list', '/stock_overview']) {
    await clerk.agent.get(path).expect(200).expect(/1 record/)
      .expect(res => assert.doesNotMatch(res.text, /West Valley/));
    await owner.agent.get(path).expect(200).expect(/West Valley/).expect(/East Orchard/);
    await clerk.agent.get(path).query({ country_id: west_site.country_id, region_id: west_site.region_id }).expect(200).expect(/0 records/);
  }
  await clerk.agent.get('/activity_logs').query({ target_type: 'stock_receipt' }).expect(200).expect(/1 record/);
  await reader.agent.get('/stock_overview').expect(200).expect(/1 record/);
  await reader.agent.get('/stock_receipt_list').expect(403);
  await reader.agent.post('/receive_stock').type('form').send({ _csrf: reader.token, id: east_order }).expect(403);
  await clerk.agent.post('/confirm_stock_receiving').send({ id: east_order }).expect(403);
  assert.equal((await PurchaseOrder.findById(east_order).lean()).total_amount_cents, 3000);
});

test('shared supplier assignments, administrator grants and session changes remain isolated', async () => {
  const east = records.east;
  const west_site = records.west;
  const data = { name: 'Shared Farm', contact_name: 'Contact', phone: '+254700000001', location: 'Farm', supplier_type: 0, is_active: true };
  const id = await create(owner, '/save_supplier_details', { ...data, city_ids: [east.city_id, west_site.city_id] });
  await clerk.agent.get('/supplier_list').query({ q: 'Shared Farm', city_id: west_site.city_id }).expect(200).expect(/0 records/);
  await open(clerk, '/edit_supplier', id).expect(200).expect(/shared supplier details/)
    .expect(res => assert.doesNotMatch(res.text, /West Valley City/));
  await post(clerk, '/update_supplier_details', { ...data, id, name: 'Forged shared name', city_ids: [east.city_id] }).expect(400);
  await post(clerk, '/update_supplier_details', { ...data, id, city_ids: [west_site.city_id] }).expect(400);
  await post(clerk, '/update_supplier_status', { id, is_active: false }).expect(409);
  await post(clerk, '/update_supplier_details', { ...data, id, city_ids: [records.east_other_city] }).expect(200);
  await west.agent.get('/supplier_list').query({ q: 'Shared Farm', city_id: west_site.city_id }).expect(200).expect(/Shared Farm/);
  await clerk.agent.get('/admin_lists').expect(200).expect(/reader@regions.example.test/)
    .expect(res => assert.doesNotMatch(res.text, /west@regions.example.test|regional-owner@example.test/));
  const admin = { email: 'forged@example.test', name: 'Forged', password, type: 0, can_view_all_regions: true };
  await post(clerk, '/save_admin_details', admin).expect(400);
  await post(clerk, '/save_admin_details', { ...admin, type: 1, can_view_all_regions: false, ...west_site }).expect(400);
  await post(reader, '/update_admin_details', { id: records.reader_admin, ...admin }).expect(403);
  await post(owner, '/update_admin_status', { id: records.owner, is_active: false }).expect(409);
  await Admin.updateOne({ _id: records.reader_admin }, { $set: { can_view_all_regions: true } });
  await reader.agent.get('/city_list').expect(403);
  await Admin.updateOne({ _id: records.reader_admin }, { $set: { can_view_all_regions: false, region_id: null } });
  await reader.agent.get('/city_list').expect(403);
  await Admin.updateOne({ _id: records.reader_admin }, { $set: { region_id: east.region_id } });
  await mongoose.connection.db.collection('regions').updateOne({ _id: new mongoose.Types.ObjectId(east.region_id) }, { $set: { is_active: false } });
  await reader.agent.get('/city_list').expect(403);
  await mongoose.connection.db.collection('regions').updateOne({ _id: new mongoose.Types.ObjectId(east.region_id) }, { $set: { is_active: true } });
  await Admin.updateOne({ _id: records.reader_admin }, { $set: { country_id: west_site.country_id, region_id: west_site.region_id } });
  await reader.agent.get('/city_list').expect(200).expect(/West Valley City/).expect(res => assert.doesNotMatch(res.text, /East Orchard City/));
});
