// Day 11: order drafts, quotes, FEFO reservations, cancellation, concurrency and access rules.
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
import { Category } from '../../shared/models/category.js';
import { City } from '../../shared/models/city.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { CustomerOrder } from '../../shared/models/customer_order.js';
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { Menu } from '../../shared/models/menu.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { Region } from '../../shared/models/region.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { test_district, test_geography } from './geography_fixture.js';

const uri = new URL(process.env.TEST_MONGO_URI ?? get_config().MONGO_URI);
if (process.env.TEST_MONGO_URI) assert.match(uri.pathname, /_test$/);
uri.pathname = `/origin_orders_${randomUUID().slice(0, 8)}_test`;
const app = create_admin_app({ logger: create_logger({ name: 'order-test', level: 'silent' }), session_secret: 'x'.repeat(40), session_store: new session.MemoryStore() });
const password = 'order-test-password';
const roles = {
  reader: ['/customer_order_list', '/customer_order_details'],
  editor: ['/customer_order_list', '/customer_order_details', '/add_customer_order', '/edit_customer_order'],
  confirmer: ['/customer_order_list', '/customer_order_details', '/confirm_customer_order'],
  canceller: ['/customer_order_list', '/customer_order_details', '/cancel_customer_order'],
  outsider: ['/customer_list'],
};
const records = {};
let sequence = 0;

async function sign_in(name) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const _csrf = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ email: name + '@orders.example.test', password, _csrf }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, path, data) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(data);
}

function open(user, path, data) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, ...data });
}

async function add_product(site, { unit = records.pcs, price = 50, minimum = 1, step = 1, ...fields } = {}) {
  sequence += 1;
  const product = await Product.create({ name_en: 'Product ' + sequence, name_so: 'Alaab ' + sequence, sku: 'ORD-' + sequence, category_id: records.category._id,
    selling_unit_id: unit._id, minimum_qty_base: minimum, increment_qty_base: step, ...fields });
  if (price) await ProductPrice.create({ ...site.location, product_id: product._id, city_id: site.city._id, price_type: 'RETAIL', amount_cents: price,
    effective_from: new Date('2025-01-01'), changed_by: records.admin._id, change_reason: 'Test price' });
  return product;
}

function add_batch(site, product, quantity, expiry_date, fields = {}) {
  sequence += 1;
  const id = new mongoose.Types.ObjectId();
  return InventoryBatch.create({ ...site.location, unique_id: 'BCH-' + sequence, product_id: product._id, product_name: product.name_en, sku: product.sku, purchase_order_id: id,
    purchase_order_item_id: id, stock_receipt_id: id, stock_receipt_item_id: id, supplier_id: id, city_id: site.city._id, warehouse_id: site.warehouse._id,
    storage_zone_id: site.zone._id, selling_unit_id: product.selling_unit_id, selling_unit_code: 'PCS', selling_conversion_factor: 1, initial_quantity_base: quantity,
    quantity_on_hand_base: quantity, total_cost_cents: quantity * 10, remaining_cost_cents: quantity * 10, currency: 'USD', received_at: new Date('2025-01-02'),
    expiry_date, expires_at: expiry_date, quality_status: 0, created_by: records.admin._id, ...fields });
}

function order_body(site, items, changes = {}) {
  return { customer_id: String(site.customer._id), customer_address_id: String(site.address._id), warehouse_id: String(site.warehouse._id), notes: '',
    items: items.map(([product, quantity]) => ({ product_id: String(product._id), quantity: String(quantity) })), idempotency_key: randomUUID(), ...changes };
}

async function save_draft(items, changes = {}, user = records.owner) {
  const response = await post(user, '/save_customer_order_draft', order_body(records.south_site, items, changes)).expect(201);
  return CustomerOrder.findById(response.body.data.id).lean();
}

async function confirm_body(order, user = records.owner) {
  const page = await open(user, '/confirm_customer_order', { id: String(order._id) }).expect(200);
  const quote_hash = page.text.match(/name="quote_hash" value="([a-f0-9]{64})"/)?.[1];
  assert.ok(quote_hash, 'the confirmation page offers a final quote');
  return { id: String(order._id), revision: order.revision, quote_hash, idempotency_key: randomUUID() };
}

async function confirm(order, user = records.owner) {
  await post(user, '/confirm_customer_order', await confirm_body(order, user)).expect(200);
  return CustomerOrder.findById(order._id).lean();
}

function cancel_body(order, reason = 'Customer changed plans') {
  return { id: String(order._id), revision: order.revision, reason, idempotency_key: randomUUID() };
}

async function balance(batch) {
  const row = await InventoryBatch.findById(batch._id).lean();
  return [row.quantity_on_hand_base, row.reserved_quantity_base];
}

function ledger(order) {
  return StockMovement.find({ reference_type: 'customer_order', reference_id: order._id }).sort('unique_id').lean();
}

async function set_price(product, amount_cents) {
  await post(records.owner, '/save_product_price', { product_id: String(product._id), city_id: String(records.south_site.city._id), retail_price: (amount_cents / 100).toFixed(2),
    change_reason: 'Price change test' }).expect(201);
}

async function add_site(location, code, name) {
  const city = await City.create({ ...location, unique_id: 'CITY-' + code, name_en: name, name_so: name, code, timezone: 'Africa/Mogadishu', storage_types: [{ name: 'Dry' }],
    adjustment_reasons: [{ name: 'Count' }], wastage_reasons: [{ name: 'Spoiled' }],
    customer_types: [{ name: 'Individual', account_classification: 'PERSONAL' }, { name: 'Hotel', account_classification: 'BUSINESS' }] });
  const district_id = await test_district(city._id, name + ' Center');
  const destination_id = await test_district(city._id, name + ' North');
  const warehouse = await Warehouse.create({ ...location, city_id: city._id, district_id, name: name + ' Warehouse', code: 'WH-' + code });
  const zone = await StorageZone.create({ ...location, name: name + ' Dry', code: 'SZ-' + code, warehouse_id: warehouse._id, storage_type_id: city.storage_types[0]._id });
  const response = await post(records.owner, '/save_delivery_route', { city_id: String(city._id), source_district_id: district_id, destination_district_id: destination_id,
    delivery_fee: '1.00', is_active: true }).expect(201);
  const site = { location, city, warehouse, zone, district_id, destination_id, route: await DeliveryRoute.findById(response.body.data.id).lean() };
  const [customer, address] = await add_customer(site, 'Individual');
  Object.assign(site, { customer, address });
  return site;
}

async function add_customer(site, type, fields = {}, district_id = site.destination_id) {
  sequence += 1;
  const customer_type = site.city.customer_types.find((row) => row.name === type);
  let response = await post(records.owner, '/save_customer_details', { city_id: String(site.city._id), customer_type_id: String(customer_type._id), first_name: 'Order', last_name: 'Tester ' + sequence,
    phone: '0' + (610000000 + sequence), email: '', preferred_language: 'so', is_active: true, notes: '', ...fields }).expect(201);
  const customer = await Customer.findById(response.body.data.id).lean();
  response = await post(records.owner, '/save_customer_address', address_body(customer, district_id)).expect(201);
  return [customer, await CustomerAddress.findById(response.body.data.id).lean()];
}

function address_body(customer, district_id) {
  return { customer_id: String(customer._id), district_id, address_name: 'Home', address: 'Near the test market', landmark: '',
    contact_name: '', contact_phone: '', delivery_instructions: '', is_default: true, is_active: true };
}

before(async () => {
  assert.match(uri.pathname, /^\/origin_orders_[a-f0-9]{8}_test$/);
  await mongoose.connect(uri.toString(), { autoIndex: false });
  await seed_master_data();
  await seed_menus();
  const scope = await test_geography();
  const central = await Region.create({ country_id: scope.country_id, unique_id: 'REG-CENTRAL', code: 'CENTRAL', name_en: 'Central', name_so: 'Bartamaha' });
  const grants = {};
  for (const menu of await Menu.find({ url: { $ne: null } }).lean()) grants[menu.url] = menu._id;
  const hash = createHash('md5').update(password).digest('hex');
  const admins = [
    { name: 'Owner', email_normalized: 'owner@orders.example.test', type: 0, can_view_all_regions: true, password: hash },
    { name: 'South Admin', email_normalized: 'south@orders.example.test', type: 0, ...scope, password: hash },
    { name: 'Central Admin', email_normalized: 'central@orders.example.test', type: 0, ...scope, region_id: central._id, password: hash },
  ];
  for (const [name, urls] of Object.entries(roles)) {
    admins.push({ name, email_normalized: name + '@orders.example.test', type: 1, ...scope, password: hash, url_array: urls.map((url) => grants[url]) });
  }
  await Admin.create(admins);
  records.admin = await Admin.findOne({ name: 'Owner' }).lean();
  for (const role of ['owner', 'south', 'central', ...Object.keys(roles)]) records[role] = await sign_in(role);
  records.category = await Category.findOne({ name_en: 'Fruits' }).lean();
  records.pcs = await Unit.findOne({ code: 'PCS' }).lean();
  records.kg = await Unit.findOne({ code: 'KG' }).lean();
  records.south_site = await add_site({ country_id: scope.country_id, region_id: scope.region_id }, 'STH', 'South City');
  records.central_site = await add_site({ country_id: scope.country_id, region_id: String(central._id) }, 'CTR', 'Central City');
});

after(async () => {
  assert.match(mongoose.connection.db.databaseName, /^origin_orders_[a-f0-9]{8}_test$/);
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('O01–O02 a draft reserves nothing, and confirmation reserves the exact quoted order', async () => {
  const site = records.south_site;
  const mango = await add_product(site);
  const potato = await add_product(site, { unit: records.kg, price: 100, minimum: 500, step: 500 });
  const mango_batch = await add_batch(site, mango, 30, new Date('2099-01-01'));
  const potato_batch = await add_batch(site, potato, 20000, new Date('2099-01-01'), { selling_unit_code: 'KG', selling_conversion_factor: 1000 });
  records.mango = mango;
  const items = [[mango, 4], [potato, '3.5']];
  const quote = await post(records.owner, '/get_customer_order_quote', order_body(site, items)).expect(200);
  assert.deepEqual([quote.body.data.subtotal_cents, quote.body.data.delivery_fee_cents, quote.body.data.total_amount_cents, quote.body.data.issues], [550, 100, 650, []]);
  const order = await save_draft(items);
  assert.match(order.unique_id, /^ORD-[1-9]\d*$/);
  assert.deepEqual([order.status, order.total_amount_cents, order.items[1].quantity_base, order.items[1].allocations], [0, 650, 3500, []]);
  assert.deepEqual([await balance(mango_batch), await balance(potato_batch)], [[30, 0], [20000, 0]]);
  assert.equal((await ledger(order)).length, 0);

  const edited = await post(records.owner, '/update_customer_order_draft', { ...order_body(site, items), id: String(order._id), revision: 0, notes: 'Call first' }).expect(200);
  assert.equal(edited.body.data.revision, 1);
  await post(records.owner, '/update_customer_order_draft', { ...order_body(site, items), id: String(order._id), revision: 0 }).expect(409);
  const confirmed = await confirm(await CustomerOrder.findById(order._id).lean());
  assert.deepEqual([confirmed.status, confirmed.subtotal_cents, confirmed.delivery_fee_cents, confirmed.total_amount_cents], [1, 550, 100, 650]);
  assert.deepEqual([confirmed.route_snapshot.source_district_name, confirmed.route_snapshot.destination_district_name, confirmed.route_snapshot.delivery_fee_cents, confirmed.zone_snapshot],
    ['South City Center', 'South City North', 100, null]);
  assert.deepEqual([confirmed.address_snapshot.district_name, confirmed.address_snapshot.location], ['South City North', null]);
  assert.deepEqual([await balance(mango_batch), await balance(potato_batch)], [[30, 4], [20000, 3500]]);
  const movements = await ledger(confirmed);
  assert.deepEqual(movements.map((row) => [row.movement_type, row.quantity_base, row.quantity_before_base, row.quantity_after_base, row.reserved_before_base, row.reserved_after_base]),
    [[8, 4, 30, 30, 0, 4], [8, 3500, 20000, 20000, 0, 3500]]);
  await post(records.owner, '/update_customer_order_draft', { ...order_body(site, items), id: String(order._id), revision: confirmed.revision }).expect(409);
  await open(records.owner, '/edit_customer_order', { id: String(order._id) }).expect(409);
  const logs = await ActivityLog.find({ target_id: order._id }).lean();
  assert.deepEqual(logs.map((log) => log.action).sort(), ['customer_order_confirmed', 'customer_order_created', 'customer_order_updated']);
  assert.doesNotMatch(JSON.stringify(logs), /Tester|test market|\+25261/);
  records.confirmed = confirmed;
});

test('O03–O06 FEFO splits batches, cancellation releases the same batches once, and retries change nothing', async () => {
  const site = records.south_site;
  const product = await add_product(site);
  const later = await add_batch(site, product, 50, new Date('2099-02-01'));
  const sooner = await add_batch(site, product, 30, new Date('2099-01-01'));
  const draft = await save_draft([[product, 40]]);
  const body = await confirm_body(draft);
  const answers = await Promise.all([post(records.owner, '/confirm_customer_order', body), post(records.owner, '/confirm_customer_order', body)]);
  assert.deepEqual(answers.map((row) => row.status), [200, 200]);
  await post(records.owner, '/confirm_customer_order', body).expect(200);
  await post(records.owner, '/confirm_customer_order', { ...body, quote_hash: 'a'.repeat(64) }).expect(409).expect(/KEY_REUSED/);
  await post(records.owner, '/confirm_customer_order', { ...body, idempotency_key: randomUUID() }).expect(409).expect(/ORDER_CHANGED/);
  const order = await CustomerOrder.findById(draft._id).lean();
  assert.deepEqual(order.items[0].allocations.map((row) => [row.batch_code, row.quantity_base]), [[sooner.unique_id, 30], [later.unique_id, 10]]);
  assert.deepEqual([await balance(sooner), await balance(later)], [[30, 30], [50, 10]]);
  assert.equal((await ledger(order)).length, 2);
  const lookup = await post(records.owner, '/get_order_products', { customer_id: String(site.customer._id), warehouse_id: String(site.warehouse._id), q: product.sku }).expect(200);
  assert.equal(lookup.body.data.results[0].available, 40);

  await post(records.owner, '/cancel_customer_order', cancel_body(order, ' ')).expect(400);
  const cancellation = cancel_body(order);
  const cancelled = await Promise.all([post(records.owner, '/cancel_customer_order', cancellation), post(records.owner, '/cancel_customer_order', cancellation)]);
  assert.deepEqual(cancelled.map((row) => row.status), [200, 200]);
  await post(records.owner, '/cancel_customer_order', { ...cancellation, reason: 'Another reason' }).expect(409).expect(/KEY_REUSED/);
  await post(records.owner, '/cancel_customer_order', { ...cancellation, idempotency_key: randomUUID() }).expect(409);
  const after_cancel = await CustomerOrder.findById(order._id).lean();
  assert.equal(after_cancel.status, 2);
  assert.equal(after_cancel.items[0].allocations.length, 2, 'the allocation history is kept');
  assert.deepEqual([await balance(sooner), await balance(later)], [[30, 0], [50, 0]]);
  assert.deepEqual((await ledger(order)).map((row) => [row.movement_type, row.quantity_base, row.reserved_after_base]), [[8, 30, 30], [8, 10, 10], [9, 30, 0], [9, 10, 0]]);

  const unused = await save_draft([[product, 10]]);
  await post(records.owner, '/cancel_customer_order', cancel_body(unused)).expect(200);
  assert.equal((await ledger(unused)).length, 0);
  assert.deepEqual(await balance(sooner), [30, 0]);
});

test('O06 repeated draft submissions create one order', async () => {
  const body = order_body(records.south_site, [[records.mango, 1]]);
  const answers = await Promise.all([1, 2, 3].map(() => post(records.owner, '/save_customer_order_draft', body)));
  assert.equal(new Set(answers.map((row) => row.body.data?.id)).size, 1);
  assert.equal(await CustomerOrder.countDocuments({ unique_id: answers[0].body.data.unique_id }), 1);
  await post(records.owner, '/save_customer_order_draft', { ...body, notes: 'Different' }).expect(409).expect(/KEY_REUSED/);
});

test('O07–O08 competing orders never over-reserve and one short line rejects the whole order', async () => {
  const site = records.south_site;
  const product = await add_product(site);
  const batches = [await add_batch(site, product, 30, new Date('2099-01-01')), await add_batch(site, product, 50, new Date('2099-02-01'))];
  const drafts = [await save_draft([[product, 60]]), await save_draft([[product, 60]])];
  const bodies = await Promise.all(drafts.map((draft) => confirm_body(draft)));
  const answers = await Promise.all(bodies.map((body) => post(records.owner, '/confirm_customer_order', body)));
  assert.deepEqual(answers.map((row) => row.status).sort(), [200, 409]);
  assert.equal(answers.find((row) => row.status === 409).body.error.code, 'INSUFFICIENT_STOCK');
  assert.deepEqual([await balance(batches[0]), await balance(batches[1])], [[30, 30], [50, 30]]);

  const plenty = await add_product(site);
  const batch = await add_batch(site, plenty, 100, new Date('2099-01-01'));
  const draft = await save_draft([[plenty, 20], [product, 20]]);
  const body = await confirm_body(draft);
  await InventoryBatch.updateOne({ _id: batches[1]._id }, { $inc: { reserved_quantity_base: 5, revision: 1 } });
  await post(records.owner, '/confirm_customer_order', body).expect(409).expect(/INSUFFICIENT_STOCK/);
  assert.deepEqual(await balance(batch), [100, 0]);
  assert.equal((await CustomerOrder.findById(draft._id).lean()).status, 0);
});

test('O07 many small orders on one batch reserve exactly their total', async () => {
  const site = records.south_site;
  const product = await add_product(site);
  const batch = await add_batch(site, product, 45, new Date('2099-01-01'));
  const bodies = [];
  for (let number = 0; number < 6; number += 1) bodies.push(await confirm_body(await save_draft([[product, 10]])));
  const answers = await Promise.all(bodies.map((body) => post(records.owner, '/confirm_customer_order', body)));
  assert.deepEqual(answers.map((row) => row.status).sort(), [200, 200, 200, 200, 409, 409]);
  assert.deepEqual(await balance(batch), [45, 40]);
});

test('O09 a failure after an allocation rolls back stock, ledger, order and log', async (t) => {
  const site = records.south_site;
  const product = await add_product(site);
  const batches = [await add_batch(site, product, 30, new Date('2099-01-01')), await add_batch(site, product, 50, new Date('2099-02-01'))];
  const draft = await save_draft([[product, 40]]);
  const body = await confirm_body(draft);
  const failure = t.mock.method(StockMovement, 'insertMany', async () => { throw new Error('Forced ledger failure'); });
  await post(records.owner, '/confirm_customer_order', body).expect(500);
  assert.equal(failure.mock.callCount(), 1);
  failure.mock.restore();
  assert.deepEqual([await balance(batches[0]), await balance(batches[1])], [[30, 0], [50, 0]]);
  assert.equal((await CustomerOrder.findById(draft._id).lean()).status, 0);
  assert.equal((await ledger(draft)).length, 0);
  assert.equal(await ActivityLog.countDocuments({ target_id: draft._id, action: 'customer_order_confirmed' }), 0);
  await post(records.owner, '/confirm_customer_order', body).expect(200);
  const order = await CustomerOrder.findById(draft._id).lean();

  const log_failure = t.mock.method(ActivityLog, 'create', async () => { throw new Error('Forced log failure'); });
  await post(records.owner, '/cancel_customer_order', cancel_body(order)).expect(500);
  log_failure.mock.restore();
  assert.deepEqual([await balance(batches[0]), await balance(batches[1])], [[30, 30], [50, 10]]);
  assert.equal((await CustomerOrder.findById(order._id).lean()).status, 1);
});

test('O10 held, expired, undated and other-warehouse stock is excluded, and invalid items are rejected', async () => {
  const site = records.south_site;
  const product = await add_product(site, { minimum: 2, step: 2 });
  await add_batch(site, product, 100, new Date('2099-01-01'), { quality_status: 1 });
  await add_batch(site, product, 100, new Date('2020-01-01'));
  await add_batch(site, product, 100, undefined);
  const other = await Warehouse.create({ ...site.location, city_id: site.city._id, name: 'Second Warehouse', code: 'WH-2' });
  const other_zone = await StorageZone.create({ ...site.location, name: 'Second', code: 'SZ-2', warehouse_id: other._id, storage_type_id: site.city.storage_types[0]._id });
  await add_batch(site, product, 100, new Date('2099-01-01'), { warehouse_id: other._id, storage_zone_id: other_zone._id });
  const quote = await post(records.owner, '/get_customer_order_quote', order_body(site, [[product, 10]])).expect(200);
  assert.equal(quote.body.data.items[0].available, 0);
  assert.equal(quote.body.data.issues[0].code, 'INSUFFICIENT_STOCK');

  const weight = await add_product(site, { unit: records.kg, minimum: 500, step: 500 });
  const blocked = await add_product(site, { allow_one_time_order: false });
  const inactive = await add_product(site, { is_active: false });
  const invalid = [[[product, 1]], [[product, 3]], [[product, 0]], [[product, -2]], [[product, '2.0']], [[product, 'abc']], [[weight, '0.6']], [[weight, '0.0001']],
    [[product, 2], [product, 4]], [[blocked, 1]], [[inactive, 1]], [[{ _id: new mongoose.Types.ObjectId() }, 1]], [[{ _id: 'bad' }, 1]], [[product, '9'.repeat(16)]]];
  for (const items of invalid) await post(records.owner, '/save_customer_order_draft', order_body(site, items)).expect(400);
  for (const path of ['/save_customer_order_draft', '/get_customer_order_quote']) await post(records.owner, path, order_body(site, [], { items: 'x' })).expect(400);

  const business_only = await add_product(site, { allow_business_order: false });
  const [business, address] = await add_customer(site, 'Hotel', { business_name: 'Test Hotel' });
  records.business = [business, address];
  await post(records.owner, '/save_customer_order_draft', order_body(site, [[business_only, 1]], { customer_id: String(business._id), customer_address_id: String(address._id) })).expect(400);
});

test('O11 delivery fees come from the active route for every order size', async () => {
  const site = records.south_site;
  const [tomato, potato, mango] = [await add_product(site, { unit: records.kg, price: 120, minimum: 500, step: 500 }), await add_product(site, { unit: records.kg, price: 100, minimum: 500, step: 500 }), await add_product(site)];
  for (const [product, quantity] of [[tomato, 5000], [potato, 9000], [mango, 90]]) await add_batch(site, product, quantity, new Date('2099-01-01'));
  const quote = async (items, changes) => (await post(records.owner, '/get_customer_order_quote', order_body(site, items, changes)).expect(200)).body.data;
  const example = await quote([[tomato, '1.5'], [potato, 4], [mango, 5]]);
  assert.deepEqual(example.items.map((row) => row.line_total_cents), [180, 400, 250]);
  assert.deepEqual([example.subtotal_cents, example.delivery_fee_cents, example.total_amount_cents, example.issues], [830, 100, 930, []]);
  assert.equal((await quote([[mango, 1]])).total_amount_cents, 150, 'no minimum order applies');
  assert.equal((await quote([[mango, 80]])).total_amount_cents, 4100, 'no free-delivery threshold applies');

  const [neighbour, address] = await add_customer(site, 'Individual', {}, site.district_id);
  const ids = { customer_id: String(neighbour._id), customer_address_id: String(address._id) };
  const missing = await quote([[mango, 4]], ids);
  assert.deepEqual([missing.issues[0].code, missing.delivery_fee_cents, missing.total_amount_cents], ['DELIVERY_UNAVAILABLE', null, null]);
  await post(records.owner, '/save_delivery_route', { city_id: String(site.city._id), source_district_id: site.district_id, destination_district_id: site.district_id, delivery_fee: '0.50', is_active: true }).expect(201);
  assert.equal((await quote([[mango, 4]], ids)).total_amount_cents, 250, 'the same district has its own route');
});

test('one warehouse with a district is chosen automatically, and several need a choice', async () => {
  const site = records.south_site;
  const { mango } = records;
  const options = async () => (await post(records.owner, '/get_order_customer_options', { customer_id: String(site.customer._id) }).expect(200)).body.data;
  assert.equal(await Warehouse.countDocuments({ city_id: site.city._id, is_active: true }), 2);
  assert.deepEqual((await options()).warehouses.map((row) => row.name), ['South City Warehouse'], 'a warehouse without a district is not offered');
  assert.deepEqual([(await options()).addresses[0].district, (await options()).addresses[0].is_deliverable], ['South City North', true]);
  const automatic = await save_draft([[mango, 2]], { warehouse_id: '' });
  assert.deepEqual([String(automatic.warehouse_id), automatic.warehouse_name, automatic.total_amount_cents], [String(site.warehouse._id), 'South City Warehouse', 200]);

  const second = await Warehouse.findOne({ city_id: site.city._id, district_id: null }).lean();
  const without_district = await save_draft([[mango, 2]], { warehouse_id: String(second._id) });
  assert.equal(without_district.total_amount_cents, null);
  assert.match((await open(records.owner, '/confirm_customer_order', { id: String(without_district._id) }).expect(200)).text, /Second Warehouse has no district/);
  await post(records.owner, '/update_warehouse_details', { id: String(second._id), name: second.name, city_id: String(site.city._id), district_id: site.destination_id }).expect(200);
  const choose = await post(records.owner, '/get_customer_order_quote', order_body(site, [[mango, 2]], { warehouse_id: '' })).expect(200);
  assert.equal(choose.body.data.issues[0].code, 'WAREHOUSE_REQUIRED');
  assert.equal((await options()).warehouses.length, 2);
  await Warehouse.updateOne({ _id: second._id }, { $set: { is_active: false } });
  await Warehouse.updateOne({ _id: site.warehouse._id }, { $set: { district_id: null } });
  assert.match((await post(records.owner, '/get_customer_order_quote', order_body(site, [[mango, 2]], { warehouse_id: '' })).expect(200)).body.data.issues[0].message, /no active warehouse with a district/);
  await Warehouse.updateOne({ _id: site.warehouse._id }, { $set: { district_id: site.district_id } });
});

test('orders made with the old delivery zones keep their fee and zone', async () => {
  const site = records.south_site;
  const draft = await save_draft([[records.mango, 2]]);
  const zone_snapshot = { unique_id: 'DLZ-1', name: 'Old Zone', delivery_fee_cents: 300, minimum_order_amount_cents: 500, is_free_delivery_enabled: false, free_delivery_minimum_cents: null };
  await CustomerOrder.collection.updateOne({ _id: draft._id }, { $set: { zone_snapshot, status: 1, confirmed_at: new Date(), delivery_fee_cents: 300, total_amount_cents: 400,
    'address_snapshot.location': { type: 'Point', coordinates: [45.05, 2.05] } }, $unset: { route_snapshot: '', delivery_route_id: '', 'address_snapshot.district_id': '', 'address_snapshot.district_name': '' } });
  const page = await open(records.owner, '/customer_order_details', { id: String(draft._id) }).expect(200);
  for (const text of ['DLZ-1 · Old Zone', '$3.00', '$4.00']) assert.ok(page.text.includes(text), text);
  await post(records.owner, '/cancel_customer_order', cancel_body(draft)).expect(200);
  const kept = await CustomerOrder.findById(draft._id).lean();
  assert.deepEqual([kept.zone_snapshot, kept.total_amount_cents], [zone_snapshot, 400]);
  assert.equal(String(kept.warehouse_id), String(site.warehouse._id));
});

test('O12–O13 stale quotes need acknowledgement and confirmed snapshots never change', async () => {
  const site = records.south_site;
  const product = await add_product(site, { price: 100 });
  const batch = await add_batch(site, product, 100, new Date('2099-01-01'));
  const draft = await save_draft([[product, 10]]);
  const stale = await confirm_body(draft);
  await set_price(product, 150);
  const refused = await post(records.owner, '/confirm_customer_order', stale).expect(409);
  assert.equal(refused.body.error.code, 'QUOTE_CHANGED');
  assert.equal(refused.body.error.quote.total_amount_cents, 1600);
  assert.deepEqual(await balance(batch), [100, 0]);
  const route = { id: String(site.route._id), is_active: true };
  await post(records.owner, '/update_delivery_route', { ...route, delivery_fee: '2' }).expect(200);
  await post(records.owner, '/confirm_customer_order', { ...stale, quote_hash: refused.body.error.quote.quote_hash }).expect(409).expect(/QUOTE_CHANGED/);
  const order = await confirm(draft);
  assert.deepEqual([order.items[0].unit_price_cents, order.delivery_fee_cents, order.total_amount_cents], [150, 200, 1700]);

  await set_price(product, 900);
  await post(records.owner, '/update_delivery_route', { ...route, delivery_fee: '1.00' }).expect(200);
  await post(records.owner, '/update_customer_address', { ...address_body(site.customer, site.destination_id), address: 'New place', id: String(site.address._id) }).expect(200);
  const unchanged = await CustomerOrder.findById(order._id).lean();
  assert.deepEqual([unchanged.items, unchanged.address_snapshot, unchanged.route_snapshot, unchanged.total_amount_cents], [order.items, order.address_snapshot, order.route_snapshot, order.total_amount_cents]);
  const page = await open(records.owner, '/customer_order_details', { id: String(order._id) }).expect(200);
  assert.match(page.text, /Near the test market/);
  assert.doesNotMatch(page.text, /New place/);
});

test('O14 inactive or foreign customers, addresses, routes and warehouses cannot be ordered', async () => {
  const { south_site: site, central_site: other, mango } = records;
  const [customer, address] = await add_customer(site, 'Individual');
  const ids = { customer_id: String(customer._id), customer_address_id: String(address._id) };
  const items = [[mango, 10]];
  for (const changes of [{ customer_address_id: String(site.address._id) }, { customer_address_id: String(other.address._id) }, { warehouse_id: String(other.warehouse._id) },
    { customer_id: 'bad' }, { customer_id: String(new mongoose.Types.ObjectId()) }, { warehouse_id: { $ne: null } }]) {
    await post(records.owner, '/save_customer_order_draft', order_body(site, items, { ...ids, ...changes })).expect(400);
  }
  const forged = await save_draft(items, { ...ids, unit_price_cents: 1, total_amount_cents: 1, delivery_fee_cents: 0, delivery_route_id: String(other.route._id), city_id: String(other.city._id) });
  assert.deepEqual([forged.total_amount_cents, String(forged.city_id), String(forged.delivery_route_id)], [600, String(site.city._id), String(site.route._id)]);
  const body = await confirm_body(forged);

  await post(records.owner, '/update_delivery_route_status', { id: String(site.route._id), is_active: false }).expect(200);
  await post(records.owner, '/confirm_customer_order', body).expect(409);
  await post(records.owner, '/update_delivery_route_status', { id: String(site.route._id), is_active: true }).expect(200);
  await CustomerAddress.updateOne({ _id: address._id }, { is_active: false });
  await post(records.owner, '/confirm_customer_order', body).expect(409).expect(/active address/);
  await CustomerAddress.updateOne({ _id: address._id }, { is_active: true });
  await post(records.owner, '/update_customer_status', { id: String(customer._id), is_active: false }).expect(200);
  await post(records.owner, '/confirm_customer_order', body).expect(409).expect(/inactive/);
  await post(records.owner, '/save_customer_order_draft', order_body(site, items, ids)).expect(400);
  await post(records.owner, '/get_order_customer_options', ids).expect(404);
  await post(records.owner, '/update_customer_status', { id: String(customer._id), is_active: true }).expect(200);

  const [outside, outside_address] = await add_customer(site, 'Individual', {}, await test_district(site.city._id, 'No Route'));
  const draft = await save_draft(items, { customer_id: String(outside._id), customer_address_id: String(outside_address._id) });
  const page = await open(records.owner, '/confirm_customer_order', { id: String(draft._id) }).expect(200);
  assert.match(page.text, /Delivery unavailable: there is no active route from South City Center to No Route/);
  assert.equal(draft.total_amount_cents, null);
});

test('O15 regions and menu grants are enforced on every page and action', async () => {
  const { south, central, reader, editor, confirmer, canceller, outsider, south_site: site, mango } = records;
  const id = String(records.confirmed._id);
  const draft = await save_draft([[mango, 1]], {}, editor);
  const draft_id = String(draft._id);
  await open(south, '/customer_order_details', { id }).expect(200);
  for (const path of ['/customer_order_details', '/edit_customer_order', '/confirm_customer_order']) await open(central, path, { id: draft_id }).expect(404);
  const key = { revision: 0, idempotency_key: randomUUID() };
  await post(central, '/cancel_customer_order', { ...key, id: draft_id, reason: 'Not mine' }).expect(404);
  await post(central, '/confirm_customer_order', { ...key, id: draft_id, quote_hash: 'a'.repeat(64) }).expect(404);
  await post(central, '/update_customer_order_draft', { ...order_body(site, [[mango, 1]]), id: draft_id, revision: 0 }).expect(404);
  await post(central, '/save_customer_order_draft', order_body(site, [[mango, 1]])).expect(400);
  await post(central, '/get_order_customer_options', { customer_id: String(site.customer._id) }).expect(404);
  assert.doesNotMatch((await central.agent.get('/customer_order_list').expect(200)).text, /ORD-\d/);
  const found = await post(central, '/get_order_customers', { q: 'Order' }).expect(200);
  assert.ok(found.body.data.results.every((row) => row.id !== String(site.customer._id)));

  const list = await reader.agent.get('/customer_order_list').expect(200);
  assert.doesNotMatch(list.text, /\/add_customer_order|js_cancel_order|action="\/confirm_customer_order"/);
  const details = await open(reader, '/customer_order_details', { id }).expect(200);
  assert.match(details.text, /Batch details need the inventory permission/);
  assert.doesNotMatch(details.text, /BCH-\d/);
  const writes = { '/save_customer_order_draft': ['editor'], '/update_customer_order_draft': ['editor'], '/get_customer_order_quote': ['editor'], '/get_order_customers': ['editor'],
    '/get_order_customer_options': ['editor'], '/get_order_products': ['editor'], '/confirm_customer_order': ['confirmer'], '/cancel_customer_order': ['canceller'] };
  for (const [path, allowed] of Object.entries(writes)) {
    for (const [role, user] of Object.entries({ reader, editor, confirmer, canceller, outsider })) {
      const response = await post(user, path, {});
      assert.equal(response.status === 403, !allowed.includes(role), `${role} ${path} ${response.status}`);
    }
  }
  await outsider.agent.get('/customer_order_list').expect(403);
  await editor.agent.get('/add_customer_order').expect(200);
  await reader.agent.get('/add_customer_order').expect(403);
  await editor.agent.post('/save_customer_order_draft').send(order_body(site, [[mango, 1]])).expect(403);
  await request(app).get('/customer_order_list').expect(302);
  await post(canceller, '/cancel_customer_order', cancel_body(draft)).expect(200);
});

test('O16 confirmation and cancellation racing leave one coherent result', async () => {
  const site = records.south_site;
  const product = await add_product(site);
  const batch = await add_batch(site, product, 100, new Date('2099-01-01'));
  for (let round = 0; round < 3; round += 1) {
    const draft = await save_draft([[product, 10]]);
    const body = await confirm_body(draft);
    const answers = await Promise.all([post(records.owner, '/confirm_customer_order', body), post(records.owner, '/cancel_customer_order', cancel_body(draft))]);
    assert.deepEqual(answers.map((row) => row.status).sort(), [200, 409]);
    const order = await CustomerOrder.findById(draft._id).lean();
    const rows = await ledger(order);
    if (order.status === 1) {
      assert.equal(rows.length, 1);
      const cancels = await Promise.all([1, 2].map(() => post(records.owner, '/cancel_customer_order', cancel_body(order))));
      assert.deepEqual(cancels.map((row) => row.status).sort(), [200, 409]);
    } else assert.equal(rows.length, 0);
    assert.deepEqual(await balance(batch), [100, 0]);
  }
  const draft = await save_draft([[product, 10]]);
  const body = await confirm_body(draft);
  const edit = { ...order_body(site, [[product, 20]]), id: String(draft._id), revision: 0 };
  const answers = await Promise.all([post(records.owner, '/confirm_customer_order', body), post(records.owner, '/update_customer_order_draft', edit)]);
  assert.deepEqual(answers.map((row) => row.status).sort(), [200, 409]);
  const order = await CustomerOrder.findById(draft._id).lean();
  assert.deepEqual(await balance(batch), [100, order.status * 10]);
});

test('O17 inventory actions respect reservations, and unsafe reserved stock is flagged and released', async () => {
  const site = records.south_site;
  const product = await add_product(site);
  const batch = await add_batch(site, product, 50, new Date('2099-01-01'));
  const order = await confirm(await save_draft([[product, 20]]));
  const adjustment = String(site.city.adjustment_reasons[0]._id);
  const wastage = String(site.city.wastage_reasons[0]._id);
  const operation = (revision, values) => ({ id: String(batch._id), revision, idempotency_key: randomUUID(), notes: '', ...values });
  await post(records.owner, '/confirm_stock_adjustment', operation(0, { quantity: '40', reason_id: adjustment })).expect(409).expect(/BATCH_CHANGED/);
  await post(records.owner, '/confirm_stock_adjustment', operation(1, { quantity: '19', reason_id: adjustment })).expect(400);
  await post(records.owner, '/confirm_wastage', operation(1, { quantity: '31', reason_id: wastage, disposal_date: '2025-02-01' })).expect(400);
  const target = await StorageZone.create({ ...site.location, name: 'Transfer target', code: 'SZ-T', warehouse_id: site.warehouse._id, storage_type_id: site.city.storage_types[0]._id });
  await post(records.owner, '/confirm_storage_transfer', operation(1, { quantity: '31', destination_zone_id: String(target._id) })).expect(400);
  await post(records.owner, '/confirm_wastage', operation(1, { quantity: '30', reason_id: wastage, disposal_date: '2025-02-01' })).expect(201);
  assert.deepEqual(await balance(batch), [20, 20]);

  await InventoryBatch.updateOne({ _id: batch._id }, { quality_status: 1 });
  assert.match((await open(records.owner, '/customer_order_details', { id: String(order._id) }).expect(200)).text, /On hold/);
  await InventoryBatch.updateOne({ _id: batch._id }, { quality_status: 0, expiry_date: new Date('2020-01-01') });
  assert.match((await open(records.owner, '/customer_order_details', { id: String(order._id) }).expect(200)).text, /Expired/);
  assert.match((await open(records.owner, '/customer_order_list', { q: order.unique_id, search_by: 'unique_id' }).expect(200)).text, /Stock needs attention/);
  await post(records.owner, '/cancel_customer_order', cancel_body(order)).expect(200);
  assert.deepEqual(await balance(batch), [20, 0]);
  const quote = await post(records.owner, '/get_customer_order_quote', order_body(site, [[product, 10]])).expect(200);
  assert.equal(quote.body.data.items[0].available, 0, 'released expired stock stays unsellable');
});

test('O18 list filters, details, ledger pages and URLs', async () => {
  const { owner, confirmed, business, south_site: site, mango } = records;
  const order = await save_draft([[mango, 2]], { customer_id: String(business[0]._id), customer_address_id: String(business[1]._id) });
  const search = async (filters) => (await open(owner, '/customer_order_list', filters).expect(200)).text;
  for (const [filters, found] of [[{ q: order.unique_id, search_by: 'unique_id' }, true], [{ q: 'Test Hotel', search_by: 'name' }, true], [{ q: business[0].phone, search_by: 'phone' }, true],
    [{ q: business[0].unique_id, search_by: 'customer_id' }, true], [{ account_classification: 'BUSINESS' }, true], [{ account_classification: 'PERSONAL', q: 'Test Hotel' }, false],
    [{ status: '0', q: 'Test Hotel' }, true], [{ status: '1', q: 'Test Hotel' }, false], [{ city_id: String(site.city._id), q: 'Test Hotel' }, true],
    [{ warehouse_id: String(records.central_site.warehouse._id) }, false], [{ customer_type_id: String(site.city.customer_types[1]._id) }, true], [{ from_date: '2099-01-01' }, false],
    [{ region_id: String(site.location.region_id), q: 'Test Hotel' }, true], [{ q: '.*' }, false]]) {
    assert.equal((await search(filters)).includes(`<strong>${order.unique_id}</strong>`), found, JSON.stringify(filters));
  }
  const total = await CustomerOrder.countDocuments();
  assert.ok(total > 20);
  const seen = new Set();
  for (let page = 1; page <= Math.ceil(total / 20); page += 1) {
    const text = await search({ page: String(page) });
    assert.match(text, new RegExp(`${total} records`));
    for (const [, unique_id] of text.matchAll(/<strong>(ORD-\d+)<\/strong>/g)) seen.add(unique_id);
  }
  assert.equal(seen.size, total, 'every order appears on exactly one page');
  const details = await open(owner, '/customer_order_details', { id: String(confirmed._id) }).expect(200);
  for (const text of [confirmed.unique_id, /\$6\.50/, /3\.5 KG/, /BCH-\d/, /Active/, /customer order confirmed/]) assert.match(details.text, new RegExp(text));
  for (const text of [details.text, await search({})]) assert.doesNotMatch(text, /(href|action)="[^"]*[a-f0-9]{24}/);
  await owner.agent.get('/customer_order_details').expect(404);
  const [movement] = await ledger(confirmed);
  assert.match((await open(owner, '/stock_movement_list', { movement_type: '8' }).expect(200)).text, /Reserve/);
  const ledger_page = await open(owner, '/stock_movement_details', { id: String(movement._id) }).expect(200);
  assert.match(ledger_page.text, new RegExp(confirmed.unique_id));
  assert.match(ledger_page.text, /Reserved After/);
  await open(owner, '/edit_customer_order', { id: String(order._id) }).expect(200).expect(/Test Hotel|Tester/);
});
