import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { test_district, test_geography } from './geography_fixture.js';
import session from 'express-session';
import { get_config } from '../../shared/config/env.js';
import { create_logger } from '../../shared/config/logger.js';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { Category } from '../../shared/models/category.js';
import { Product } from '../../shared/models/product.js';
import { Unit } from '../../shared/models/unit.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { get_current_prices } from '../../shared/services/pricing.js';

const test_uri = process.env.TEST_MONGO_URI || (() => {
  const url = new URL(get_config().MONGO_URI);
  url.pathname = '/organic_test';
  return url.toString();
})();
const logger = create_logger({ name: 'test', level: 'silent' });
const app = create_admin_app({ logger, session_store: new session.MemoryStore(), session_secret: 'x'.repeat(40) });
const models = [Admin, Menu, ActivityLog, City, Supplier, Warehouse, Category, Product, Unit, ProductPrice, PurchaseOrder];
const owner_email = 'procurement-owner@origin.test';
const reader_email = 'procurement-reader@origin.test';
const buyer_email = 'procurement-buyer@origin.test';
const password = 'correct-horse-battery-staple';
const ids = {};
let owner;

async function sign_in(email) {
  const agent = request.agent(app);
  const login = await agent.get('/login');
  const csrf = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ _csrf: csrf, email, password }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, csrf: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, url, body) {
  return user.agent.post(url).set('X-Requested-With', 'XMLHttpRequest').set('X-CSRF-Token', user.csrf).send(body);
}

function open_purchase_page(user, url, body) {
  return user.agent.post(url).type('form').send({ ...body, _csrf: user.csrf });
}

function charge(name, code, calculation_type, default_value, options = {}) {
  return { name, code, operation: 0, calculation_type, default_value, allow_override: false, is_required: false,
    is_active: true, sort_order: 0, ...options };
}

function city_body(extra = {}) {
  return { name_en: 'Mogadishu', name_so: 'Muqdisho', code: 'MGQ', timezone: 'Africa/Mogadishu', is_active: true, charges: [], ...geography, ...extra };
}

async function revise_city(update) {
  const city = await City.findById(ids.city).lean();
  const charges = city.procurement_settings.map((entry) => ({
    ...entry, _id: String(entry._id), default_value: (entry.calculation_type === 2 ? entry.default_percentage_bps : entry.default_amount_cents) / 100,
    ...update[entry.code],
  }));
  return post(owner, '/update_city_details', city_body({ id: ids.city, revision: city.procurement_revision, charges }));
}

async function purchase_input(extra = {}) {
  const city = await City.findById(ids.city).lean();
  return {
    city_id: ids.city, warehouse_id: ids.warehouse, supplier_id: ids.supplier, procurement_revision: city.procurement_revision,
    purchase_date: '2026-12-10', expected_delivery_date: '2026-12-11', intent: 'draft',
    items: [
      { product_id: ids.mango, purchase_unit_id: ids.box, quantity: '5', unit_cost: '12.00' },
      { product_id: ids.potato, purchase_unit_id: ids.kg, quantity: '100', unit_cost: '0.50' },
      { product_id: ids.onion, purchase_unit_id: ids.kg, quantity: '50', unit_cost: '0.60' },
    ],
    charges: [{ charge_id: ids.manual, value: 1000 }], ...extra,
  };
}

let geography;

before(async () => {
  assert.match(new URL(test_uri).pathname, /_test$/);
  await mongoose.connect(test_uri, { serverSelectionTimeoutMS: 15000, autoIndex: false });
  geography = await test_geography();
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.connection.db.collection('counters').deleteOne({ _id: 'purchase_order' });
  await seed_menus();
  await seed_master_data();
  await City.updateMany({}, { $set: geography });
  const menus = await Menu.find({ url: { $ne: null } }).lean();
  const grant = (url) => menus.find((menu) => menu.url === url)._id;
  const hash = createHash('md5').update(password).digest('hex');
  await Admin.create([
    { name: 'Procurement Owner', type: 0, can_view_all_regions: true, email_normalized: owner_email, password: hash },
    { name: 'Buyer', type: 1, ...geography, email_normalized: buyer_email, password: hash, additional_url_array: [grant('/add_purchase_order')] },
    { name: 'Reader', type: 1, ...geography, email_normalized: reader_email, password: hash,
      url_array: ['/city_list', '/purchase_order_list', '/supplier_list'].map(grant), additional_url_array: [grant('/purchase_order_details')] },
  ]);
  owner = await sign_in(owner_email);
  ids.city = String((await City.findOne({ code: 'MGQ' }).lean())._id);
  const category = await Category.findOne({ name_en: 'Vegetables' });
  ids.kg = String((await Unit.findOne({ code: 'KG' }))._id);
  ids.pcs = String((await Unit.findOne({ code: 'PCS' }))._id);
  ids.box = String((await Unit.create({ name_en: 'Box', name_so: 'Sanduuq', code: 'BOX', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: 1 }))._id);
  ids.sack = String((await Unit.create({ name_en: 'Sack', name_so: 'Jooni', code: 'SACK', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: 1 }))._id);
  ids.gram = String((await Unit.create({ name_en: 'Gram', name_so: 'Garaam', code: 'G', unit_type: 'WEIGHT', base_unit: 'gram', conversion_factor: 1 }))._id);
  for (const [name_en, name_so, selling_unit_id] of [['Mango', 'Cambe', ids.pcs], ['Potato', 'Baradho', ids.kg], ['Onion', 'Basal', ids.kg]]) {
    const product = await Product.create({ name_en, name_so, sku: 'PO-' + name_en.toUpperCase(), category_id: category._id,
      selling_unit_id, minimum_qty_base: selling_unit_id === ids.kg ? 1000 : 1, increment_qty_base: selling_unit_id === ids.kg ? 1000 : 1 });
    ids[name_en.toLowerCase()] = String(product._id);
  }
});

after(async () => {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.connection.db.collection('counters').deleteOne({ _id: 'purchase_order' });
  await mongoose.disconnect();
});

test('city pages, case-insensitive name uniqueness, numeric charge definitions and distinct city defaults', async () => {
  const another = await post(owner, '/save_city_details', city_body({
    code: 'BRB', name_en: 'Berbera', name_so: 'Berbera', charges: [charge('Packaging', 'PACK', 1, '5')],
  })).expect(201);
  ids.other_city = another.body.data.id;
  await post(owner, '/save_city_details', city_body({ name_en: 'Different', name_so: 'Different' })).expect(409);
  await post(owner, '/save_city_details', city_body({ code: 'NEW', name_en: '  mOGADISHU ', name_so: 'Different' })).expect(409)
    .expect((response) => assert.ok(response.body.error.fields.name_en));
  await post(owner, '/save_city_details', city_body({ code: 'NEW', name_en: 'Different', name_so: 'MUQDISHO' })).expect(409)
    .expect((response) => assert.ok(response.body.error.fields.name_so));
  const charges = [
    charge('Transportation', 'TRANSPORT', 0, '10', { is_required: true, sort_order: 1 }),
    charge('Loading', 'LOADING', 1, '2', { sort_order: 2 }),
    charge('Other costs', 'OTHER', 0, '0', { sort_order: 3 }),
    charge('Supplier discount', 'DISCOUNT', 2, '2', { operation: 1, allow_override: true, sort_order: 4 }),
  ];
  await post(owner, '/update_city_details', city_body({ id: ids.city, revision: 0, charges: [...charges, charges[0]] })).expect(400);
  await post(owner, '/update_city_details', city_body({ id: ids.city, revision: 0, charges })).expect(200);
  const city = await City.collection.findOne({ _id: new mongoose.Types.ObjectId(ids.city) });
  assert.deepEqual(Object.keys(city).filter((key) => key.startsWith('name_')).sort(), ['name_en', 'name_so']);
  for (const entry of city.procurement_settings) ids[entry.code.toLowerCase()] = String(entry._id);
  ids.manual = ids.transport;
  const discount = city.procurement_settings.find((entry) => entry.code === 'DISCOUNT');
  assert.equal(discount.operation, 1);
  assert.equal(discount.calculation_type, 2);
  assert.equal(discount.default_percentage_bps, 200);
  await owner.agent.get('/city_list?q=mogadishu&status=1').expect(200).expect(/Mogadishu/);
  await owner.agent.get('/add_city').expect(200);
  await open_purchase_page(owner, '/edit_city', { id: ids.city }).expect(200).expect(/Deduct/);
  await open_purchase_page(owner, '/city_details', { id: ids.city }).expect(200).expect(/Supplier discount/);
  const settings = await owner.agent.get('/get_city_procurement_settings?city_id=' + ids.other_city).expect(200);
  assert.deepEqual(settings.body.data.charges.map((entry) => entry.default_amount_cents), [500]);
  ids.other_charge = settings.body.data.charges[0]._id;
});

test('warehouses preserve legacy labels and suppliers separate location from operating cities', async () => {
  const old = await Warehouse.create({ code: 'OLD', name: 'Old warehouse', city: 'Unknown legacy town' });
  const warehouse = await post(owner, '/save_warehouse_details', { city_id: ids.city, district_id: await test_district(ids.city), name: 'Main Warehouse', code: 'MAIN' }).expect(201);
  assert.equal((await Warehouse.findById(old._id)).city, 'Unknown legacy town');
  assert.equal((await Warehouse.findById(old._id)).city_id, null);
  ids.warehouse = warehouse.body.data.id;
  const other = await post(owner, '/save_warehouse_details', { city_id: ids.other_city, district_id: await test_district(ids.other_city), name: 'Berbera Warehouse', code: 'BRB' }).expect(201);
  ids.other_warehouse = other.body.data.id;
  await post(owner, '/save_warehouse_details', { city_id: new mongoose.Types.ObjectId(), name: 'Wrong City', code: 'ERR' }).expect(400);
  const fields = { name: 'Ahmed Farm', supplier_type: 0, contact_name: 'Ahmed', phone: '00252 611-234567', location: 'Afgooye', city_ids: [ids.city], is_active: true };
  const supplier = await post(owner, '/save_supplier_details', fields).expect(201);
  ids.supplier = supplier.body.data.id;
  await post(owner, '/update_supplier_details', { ...fields, id: ids.supplier, email: 'AHMED@EXAMPLE.TEST' }).expect(200);
  const saved = await Supplier.findById(ids.supplier).lean();
  assert.equal(saved.phone, '+252611234567');
  assert.equal(saved.email, 'ahmed@example.test');
  assert.equal(saved.location, 'Afgooye');
  await owner.agent.get('/add_supplier').expect(200);
  await open_purchase_page(owner, '/edit_supplier', { id: ids.supplier }).expect(200);
  await open_purchase_page(owner, '/supplier_details', { id: ids.supplier }).expect(200).expect(/Afgooye/);
  await owner.agent.get('/supplier_list?city_id=' + ids.city + '&supplier_type=0').expect(200).expect(/Ahmed Farm/);
  await owner.agent.get('/add_purchase_order').expect(200);
  const settings = await owner.agent.get('/get_city_procurement_settings?city_id=' + ids.city).expect(200);
  assert.deepEqual(settings.body.data.warehouses.map((row) => row._id), [ids.warehouse]);
  assert.deepEqual(settings.body.data.suppliers.map((row) => row._id), [ids.supplier]);
});

test('concurrent purchase creation assigns sequential IDs and can resume an existing sequence', async () => {
  const input = await purchase_input({ unique_id: 'PU-999', purchase_order_number: 'untrusted' });
  const responses = await Promise.all(Array.from({ length: 4 }, () => post(owner, '/save_purchase_order', input).expect(201)));
  const orders = await PurchaseOrder.find({ _id: { $in: responses.map((response) => response.body.data.id) } }).lean();
  assert.deepEqual(orders.map((order) => order.unique_id).sort(), ['PU-1', 'PU-2', 'PU-3', 'PU-4']);
  assert.ok(orders.every((order) => order.purchase_order_number === order.unique_id));

  const counters = mongoose.connection.db.collection('counters');
  const warehouse_counter = await counters.findOne({ _id: 'warehouse' });
  await counters.deleteOne({ _id: 'purchase_order' });
  const confirmed = await post(owner, '/save_purchase_order', { ...input, intent: 'confirm' }).expect(201);
  const order = await PurchaseOrder.findById(confirmed.body.data.id).lean();
  assert.equal(order.unique_id, 'PU-5');
  assert.equal(order.status, 1);
  assert.deepEqual(await counters.findOne({ _id: 'warehouse' }), warehouse_counter);
  await owner.agent.get('/purchase_order_list').query({ search_by: 'unique_id', q: 'PU-5' }).expect(200).expect(/<td[^>]*>PU-5<\/td>/);
  await open_purchase_page(owner, '/supplier_purchase_history', { supplier_id: ids.supplier, search_by: 'unique_id', q: 'PU-5', page: 1 })
    .expect(200).expect(/<td[^>]*>PU-5<\/td>/).expect(/name="page" value="1" aria-current="page"/);
});

test('purchases reject incompatible references, invalid items and charges', async () => {
  const sample = await purchase_input();
  const invalid = [
    { warehouse_id: ids.other_warehouse },
    { city_id: ids.other_city, warehouse_id: ids.other_warehouse, procurement_revision: 0, charges: [] },
    { items: [] },
    { items: [{ ...sample.items[0], quantity: '1.5' }] },
    { items: [sample.items[0], sample.items[0]] },
    { items: [{ ...sample.items[1], quantity: '0.0001' }] },
    { items: [{ ...sample.items[0], unit_cost: '9999999999999999999' }] },
    { charges: [] },
    { charges: [{ charge_id: ids.manual, value: -1 }] },
    { charges: [sample.charges[0], sample.charges[0]] },
    { charges: [...sample.charges, { charge_id: ids.loading, value: 999 }] },
  ];
  for (const values of invalid) await post(owner, '/save_purchase_order', { ...sample, ...values }).expect(400);
  await post(owner, '/save_purchase_order', { ...sample, charges: [...sample.charges, { charge_id: ids.other_charge, value: 50 }] }).expect(409);
  await post(owner, '/update_supplier_status', { id: ids.supplier, is_active: false }).expect(200);
  const unavailable = await owner.agent.get('/get_city_procurement_settings?city_id=' + ids.city).expect(200);
  assert.deepEqual(unavailable.body.data.suppliers, []);
  await post(owner, '/save_purchase_order', sample).expect(400);
  await post(owner, '/update_supplier_status', { id: ids.supplier, is_active: true }).expect(200);
});

test('drafts use exact cents and grams, preserve snapshots and support concurrent confirmation and cancellation', async () => {
  const product_before = await Product.findById(ids.potato).lean();
  const price_count = await ProductPrice.countDocuments();
  const input = await purchase_input({ total_amount_cents: 1 });
  const created = await post(owner, '/save_purchase_order', input).expect(201);
  ids.order = created.body.data.id;
  const draft = await PurchaseOrder.findById(ids.order).lean();
  assert.equal(draft.status, 0);
  assert.equal(draft.items[0].selling_unit_code, 'PCS');
  assert.equal(draft.items[0].purchase_unit_code, 'BOX');
  assert.equal(draft.items[1].ordered_quantity_base, 100000);
  assert.equal(draft.subtotal_cents, 14000);
  assert.equal(draft.total_additions_cents, 1200);
  assert.equal(draft.total_deductions_cents, 280);
  assert.equal(draft.total_amount_cents, 14920);
  assert.equal(draft.charges.find((row) => row.charge_code === 'DISCOUNT').operation, 1);
  await open_purchase_page(owner, '/edit_purchase_order', { id: ids.order }).expect(200).expect(/Saved draft charges/);
  const fractional = await post(owner, '/update_purchase_order', { ...input, id: ids.order, revision: 0,
    items: [{ ...input.items[1], quantity: '0.5', unit_cost: '1.00' }, { ...input.items[2], quantity: '1.5', unit_cost: '1.00' }] }).expect(200);
  assert.equal(fractional.body.data.id, ids.order);
  const updated = await PurchaseOrder.findById(ids.order).lean();
  assert.equal(updated.unique_id, draft.unique_id);
  assert.deepEqual(updated.items.map((item) => [item.ordered_quantity_base, item.line_total_cents]), [[500, 50], [1500, 150]]);
  const restored = await post(owner, '/update_purchase_order', { ...input, id: ids.order, revision: 1 }).expect(200);
  assert.equal(restored.body.data.id, ids.order);
  await open_purchase_page(owner, '/confirm_purchase_order', { id: ids.order }).expect(200).expect(/149.20/);
  assert.equal((await PurchaseOrder.findById(ids.order).lean()).status, 0);
  const responses = await Promise.all([1, 2].map(() => post(owner, '/confirm_purchase_order', { id: ids.order, revision: 2 })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const confirmed = await PurchaseOrder.findById(ids.order).lean();
  assert.equal(confirmed.status, 1);
  assert.equal(confirmed.unique_id, draft.unique_id);
  assert.equal(confirmed.total_amount_cents, 14920);
  assert.equal(await ActivityLog.countDocuments({ target_id: confirmed._id, action: 'purchase_order_confirmed' }), 1);
  assert.deepEqual(await Product.findById(ids.potato).lean(), product_before);
  assert.equal(await ProductPrice.countDocuments(), price_count);
  assert.equal(confirmed.receipt_count, 0);
  await post(owner, '/update_purchase_order', { ...input, id: ids.order, revision: confirmed.revision }).expect(409);
  await post(owner, '/cancel_purchase_order', { id: ids.order, revision: confirmed.revision, reason: '' }).expect(400);
  await PurchaseOrder.updateOne({ _id: ids.order }, { $set: { receipt_count: 1 } });
  await post(owner, '/cancel_purchase_order', { id: ids.order, revision: confirmed.revision, reason: 'Supplier cannot deliver' }).expect(409);
  await PurchaseOrder.updateOne({ _id: ids.order }, { $set: { receipt_count: 0 } });
  await post(owner, '/cancel_purchase_order', { id: ids.order, revision: confirmed.revision, reason: 'Supplier cannot deliver' }).expect(200);
  await post(owner, '/cancel_purchase_order', { id: ids.order, revision: confirmed.revision + 1, reason: 'Already cancelled' }).expect(409);
  await open_purchase_page(owner, '/purchase_order_details', { id: ids.order }).expect(200).expect(/Supplier cannot deliver/)
    .expect((response) => assert.ok(response.text.includes(`<h2 class="h5">${draft.unique_id}</h2>`)));
  await open_purchase_page(owner, '/supplier_purchase_history', { supplier_id: ids.supplier, status: 4, city_id: ids.city })
    .expect(200).expect(/Cancelled/).expect(/149.20/);
});

test('settings changes require draft review and preserve old financial snapshots', async () => {
  const input = await purchase_input();
  const saved = await post(owner, '/save_purchase_order', input).expect(201);
  const id = saved.body.data.id;
  await revise_city({ LOADING: { default_value: 7 }, OTHER: { is_active: false } }).then((response) => assert.equal(response.status, 200, JSON.stringify(response.body)));
  await post(owner, '/confirm_purchase_order', { id, revision: 0 }).expect(409);
  await open_purchase_page(owner, '/confirm_purchase_order', { id }).expect(200).expect(/City settings changed/);
  assert.equal((await PurchaseOrder.findById(id)).total_amount_cents, 14920);
  const refreshed = await purchase_input({ id, revision: 0 });
  await post(owner, '/update_purchase_order', refreshed).expect(409);
  await post(owner, '/update_purchase_order', { ...refreshed, review_configuration: refreshed.procurement_revision,
    charges: [...refreshed.charges, { charge_id: ids.other, value: 50 }] }).expect(409);
  await post(owner, '/update_purchase_order', { ...refreshed, review_configuration: refreshed.procurement_revision }).expect(200);
  assert.equal((await PurchaseOrder.findById(id)).total_amount_cents, 15420);
  assert.equal((await PurchaseOrder.findById(ids.order)).total_amount_cents, 14920);
  await post(owner, '/cancel_purchase_order', { id, revision: 1, reason: 'Draft no longer needed' }).expect(200);
  assert.equal(await ActivityLog.countDocuments({ target_type: 'city', action: 'city_charge_deactivated' }), 1);
});

test('new Day 7 pages and AJAX use immediate menu grants and CSRF', async () => {
  const reader = await sign_in(reader_email);
  const buyer = await sign_in(buyer_email);
  await reader.agent.get('/city_list').expect(200);
  await reader.agent.get('/edit_city?id=' + ids.city).expect(403);
  await reader.agent.get('/purchase_order_list').expect(200);
  await open_purchase_page(reader, '/purchase_order_details', { id: ids.order }).expect(200);
  await open_purchase_page(reader, '/edit_purchase_order', { id: ids.order }).expect(403);
  await open_purchase_page(reader, '/confirm_purchase_order', { id: ids.order }).expect(403);
  await open_purchase_page(reader, '/supplier_purchase_history', { supplier_id: ids.supplier }).expect(403);
  for (const path of ['/purchase_order_details', '/edit_purchase_order', '/confirm_purchase_order', '/supplier_purchase_history']) {
    const query = { id: ids.order, supplier_id: ids.supplier };
    await owner.agent.get(path).query(query).expect(404);
    await owner.agent.post(path).type('form').send(query).expect(403);
    await open_purchase_page(owner, path + '?' + new URLSearchParams(query), {}).expect(404);
    await open_purchase_page(owner, path, { id: 'invalid-id', supplier_id: 'invalid-id' }).expect(404);
  }
  await reader.agent.get('/get_city_procurement_settings?city_id=' + ids.city).expect(403);
  await post(reader, '/cancel_purchase_order', { id: ids.order, reason: 'Denied' }).expect(403);
  await post(reader, '/confirm_purchase_order', { id: ids.order, revision: 0 }).expect(403);
  await buyer.agent.get('/get_city_procurement_settings?city_id=' + ids.city).expect(200)
    .expect((response) => assert.equal(response.body.data.can_override, false));
  const input = await purchase_input();
  await post(buyer, '/save_purchase_order', { ...input, intent: 'confirm' }).expect(403);
  await post(buyer, '/save_purchase_order', { ...input, charges: [...input.charges, { charge_id: ids.discount, value: 300 }] }).expect(400);
  await buyer.agent.post('/save_purchase_order').send(input).expect(403);
});

test('supplier city multiselect validates selections and preserves existing city assignments', async () => {
  const inactive = await City.create({
    name_en: 'Inactive Supply City', name_so: 'Magaalo Aan Shaqayn', code: 'ISC', unique_id: 'CITY-ISC',
    timezone: 'Africa/Mogadishu', is_active: false,
  });
  const add = await owner.agent.get('/add_supplier').expect(200);
  assert.match(add.text, /<label[^>]+for="city_ids">Supply Cities<\/label>/);
  assert.match(add.text, /<select[^>]+id="city_ids" name="city_ids" multiple/);
  assert.match(add.text, /\/vendor\/select2\/js\/select2\.min\.js/);
  assert.doesNotMatch(add.text, /Inactive Supply City/);
  const fields = { name: 'Multi-City Supplier', supplier_type: 0, contact_name: 'Hassan', phone: '+252611234567',
    location: 'Mogadishu', is_active: true };
  for (const city_ids of [[], ids.city, [[ids.city]], [ids.city, new mongoose.Types.ObjectId()], [ids.city, inactive._id]]) {
    await post(owner, '/save_supplier_details', { ...fields, city_ids }).expect(400)
      .expect((response) => assert.ok(response.body.error.fields.city_ids));
  }

  const selected = [ids.city, ids.other_city];
  const created = await post(owner, '/save_supplier_details', { ...fields, city_ids: [...selected, ids.city.toUpperCase()] }).expect(201);
  const supplier_id = created.body.data.id;
  const supplier = await Supplier.findById(supplier_id).lean();
  assert.deepEqual(supplier.city_ids.map(String), selected);
  for (const [city_id, name] of [[ids.city, 'Mogadishu'], [ids.other_city, 'Berbera']]) {
    const edit = await open_purchase_page(owner, '/edit_supplier', { id: supplier_id }).expect(200);
    assert.ok(edit.text.includes('<option value="' + city_id + '" selected>' + name + '</option>'));
    const settings = await owner.agent.get('/get_city_procurement_settings?city_id=' + city_id).expect(200);
    assert.ok(settings.body.data.suppliers.some((entry) => entry._id === supplier_id));
  }

  await post(owner, '/update_city_status', { id: ids.other_city, is_active: false }).expect(200);
  const edit_inactive = await open_purchase_page(owner, '/edit_supplier', { id: supplier_id }).expect(200);
  assert.ok(edit_inactive.text.includes('<option value="' + ids.other_city + '" selected>Berbera (inactive)</option>'));
  await post(owner, '/update_supplier_details', { ...fields, id: supplier_id, city_ids: selected }).expect(200);
  assert.deepEqual((await Supplier.findById(supplier_id).lean()).city_ids.map(String), selected);
  await post(owner, '/update_city_status', { id: ids.other_city, is_active: true }).expect(200);
  await post(owner, '/update_supplier_details', { ...fields, id: supplier_id, city_ids: [ids.city] }).expect(200);
  assert.deepEqual((await Supplier.findById(supplier_id).lean()).city_ids.map(String), [ids.city]);
});

test('purchase item estimates use the product base units and leave line costs independent', async () => {
  const items = [
    { product_id: ids.mango, purchase_unit_id: ids.box, quantity: '5', expected_qty_per_purchase_unit: '30', unit_cost: '15', expected_inventory_qty_base: 1, line_total_cents: 1 },
    { product_id: ids.potato, purchase_unit_id: ids.sack, quantity: '4', expected_qty_per_purchase_unit: '25', unit_cost: '15' },
    { product_id: ids.potato, purchase_unit_id: ids.kg, quantity: '100', unit_cost: '0.50' },
    { product_id: ids.onion, purchase_unit_id: ids.gram, quantity: '1500', unit_cost: '0.01' },
    { product_id: ids.mango, purchase_unit_id: ids.pcs, quantity: '2', expected_qty_per_purchase_unit: '999', unit_cost: '1' },
    { product_id: ids.onion, purchase_unit_id: ids.box, quantity: '1', unit_cost: '5' },
  ];
  const draft = await purchase_input({ items });
  const created = await post(owner, '/save_purchase_order', draft).expect(201);
  const id = created.body.data.id;
  const saved = await PurchaseOrder.findById(id).lean();
  assert.deepEqual(saved.items.map((item) => item.expected_qty_per_purchase_unit_base), [30, 25000, undefined, undefined, undefined, undefined]);
  assert.deepEqual(saved.items.map((item) => item.expected_inventory_qty_base), [150, 100000, 100000, 1500, 2, undefined]);
  assert.deepEqual(saved.items.map((item) => item.ordered_quantity_base), [5, 4, 100000, 1500, 2, 1]);
  assert.deepEqual(saved.items.map((item) => item.line_total_cents), [7500, 6000, 5000, 1500, 200, 500]);
  assert.equal(saved.subtotal_cents, 20700);
  assert.equal(saved.items[0].selling_unit_id.toString(), ids.pcs);
  assert.equal(saved.items[1].selling_conversion_factor, 1000);
  assert.equal(saved.items[3].purchase_conversion_factor, 1);
  const edit = await open_purchase_page(owner, '/edit_purchase_order', { id }).expect(200);
  assert.match(edit.text, /Expected Inventory Qty/);
  assert.match(edit.text, /js_expected_qty[^>]*value="30"/);
  assert.match(edit.text, /\/vendor\/select2\/js\/select2\.min\.js/);
  const changed_items = [{ ...items[0], expected_qty_per_purchase_unit: '32' }, ...items.slice(1)];
  await post(owner, '/update_purchase_order', { ...draft, id, revision: saved.revision, items: changed_items }).expect(200);
  const updated = await PurchaseOrder.findById(id).lean();
  assert.equal(updated.items[0].expected_inventory_qty_base, 160);
  assert.equal(updated.subtotal_cents, saved.subtotal_cents);
  await post(owner, '/confirm_purchase_order', { id, revision: updated.revision }).expect(200);
  assert.deepEqual((await PurchaseOrder.findById(id).lean()).items, updated.items);
});

test('purchase quantity uses its configured base conversion without assigning a package inventory estimate', async () => {
  const crate = await Unit.create({ name_en: 'Crate', name_so: 'Qafis', code: 'CRATE', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: 12 });
  const draft = await purchase_input({ items: [{ product_id: ids.mango, purchase_unit_id: crate._id, quantity: '2', unit_cost: '15' }] });
  const created = await post(owner, '/save_purchase_order', draft).expect(201);
  const id = created.body.data.id;
  const saved = await PurchaseOrder.findById(id).lean();
  assert.equal(saved.items[0].ordered_quantity_base, 24);
  assert.equal(saved.items[0].line_total_cents, 3000);
  assert.equal(saved.items[0].expected_inventory_qty_base, undefined);

  await PurchaseOrder.collection.updateOne({ _id: saved._id }, {
    $set: { 'items.0.ordered_quantity_base': 2 },
    $unset: { 'items.0.selling_unit_id': '', 'items.0.selling_conversion_factor': '' },
  });
  await post(owner, '/confirm_purchase_order', { id, revision: saved.revision }).expect(200);
  const historical = await PurchaseOrder.findById(id).lean();
  assert.equal(historical.items[0].ordered_quantity_base, 2);
  assert.equal(historical.items[0].line_total_cents, 3000);
});

test('purchase estimates reject fractions of base units and unsafe totals', async () => {
  const item = { product_id: ids.mango, purchase_unit_id: ids.box, quantity: '5', unit_cost: '15' };
  const draft = await purchase_input();
  for (const invalid of [
    { ...item, expected_qty_per_purchase_unit: '-1' },
    { ...item, expected_qty_per_purchase_unit: '1.5' },
    { ...item, expected_qty_per_purchase_unit: ['30'] },
    { ...item, quantity: '9007199254740991', expected_qty_per_purchase_unit: '2', unit_cost: '0' },
    { ...item, purchase_unit_id: ids.kg, quantity: '0.5', expected_qty_per_purchase_unit: '1' },
    { ...item, product_id: ids.potato, expected_qty_per_purchase_unit: '0.0001' },
  ]) {
    await post(owner, '/save_purchase_order', { ...draft, items: [invalid] }).expect(400)
      .expect((response) => assert.match(response.body.error.message, /expected/i));
  }
});

test('pricing is resolved by city and legacy prices remain visible as unassigned', async () => {
  await post(owner, '/save_product_price', { city_id: ids.city, product_id: ids.mango, retail_price: '0.50', wholesale_price: '0.30', change_reason: 'Opening price' }).expect(201);
  await post(owner, '/save_product_price', { city_id: ids.other_city, product_id: ids.mango, retail_price: '0.60', change_reason: 'Berbera opening price' }).expect(201);
  const now = new Date();
  const mgq = (await get_current_prices([ids.mango], now, ids.city))[ids.mango];
  const brb = (await get_current_prices([ids.mango], now, ids.other_city))[ids.mango];
  assert.deepEqual([mgq.RETAIL.amount_cents, mgq.WHOLESALE.amount_cents, brb.RETAIL.amount_cents, brb.WHOLESALE], [50, 30, 60, undefined]);
  await ProductPrice.collection.insertOne({ product_id: new mongoose.Types.ObjectId(ids.mango), price_type: 'RETAIL', amount_cents: 20,
    currency: 'USD', effective_from: new Date('2020-01-01'), effective_to: new Date('2020-02-01'), change_reason: 'Old legacy price' });
  await owner.agent.get('/product_price_history?city_id=unassigned').expect(200).expect(/Old legacy price/);
  await owner.agent.get('/product_price_list?city_id=' + ids.other_city).expect(200).expect(/Not Set/);
  await open_purchase_page(owner, '/update_product_price', { id: ids.mango, city_id: ids.other_city }).expect(200).expect(/Berbera/);
});

