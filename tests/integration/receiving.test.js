import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { test_geography } from './geography_fixture.js';
import request from 'supertest';
import session from 'express-session';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { get_config } from '../../shared/config/env.js';
import { create_logger } from '../../shared/config/logger.js';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Unit } from '../../shared/models/unit.js';
import { Category } from '../../shared/models/category.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';

const test_uri = process.env.TEST_MONGO_URI ?? (() => {
  const url = new URL(get_config().MONGO_URI);
  url.pathname = '/organic_test';
  return url.toString();
})();
const app = create_admin_app({
  logger: create_logger({ name: 'test', level: 'silent' }), session_store: new session.MemoryStore(), session_secret: 'x'.repeat(40),
});
const models = [Admin, Menu, ActivityLog, City, Warehouse, StorageZone, Supplier, Unit, Category, Product, ProductPrice, PurchaseOrder, StockReceipt, InventoryBatch, StockMovement];
const password = 'test-receiving-password';
const ids = {};
let owner;
let reader;
let receiver;
let city;
let sample;

async function sign_in(email) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const token = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ _csrf: token, email, password }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function open(user, path, id) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, id: String(id) });
}

function post(user, path, payload) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(payload);
}

async function purchase(items, { intent = 'confirm', total_charge = 0, discount = 0 } = {}) {
  const config = await City.findById(city._id).lean();
  const response = await post(owner, '/save_purchase_order', {
    intent, city_id: String(city._id), warehouse_id: ids.warehouse, supplier_id: ids.supplier, purchase_date: '2025-01-01',
    procurement_revision: config.procurement_revision, items, charges: [
      { charge_id: String(config.procurement_settings[0]._id), value: total_charge },
      { charge_id: String(config.procurement_settings[1]._id), value: discount },
    ],
  }).expect(201);
  return PurchaseOrder.findById(response.body.data.id).lean();
}

function mango(quantity, cost) {
  return { product_id: ids.mango, purchase_unit_id: ids.box, quantity, unit_cost: cost, expected_qty_per_purchase_unit: '10' };
}

function potato(quantity, cost) {
  return { product_id: ids.potato, purchase_unit_id: ids.kg, quantity, unit_cost: cost };
}

function receiving(order, items, received_at = '2025-01-03T10:30') {
  return { id: String(order._id), revision: order.revision, idempotency_key: randomUUID(), received_at, items };
}

function line(item, purchased, actual, accepted, overrides = {}) {
  return { purchase_order_item_id: String(item._id), received_purchase_quantity: purchased, actual_quantity: actual,
    accepted_quantity: accepted, accepted_storage_zone_id: ids.accept, ...overrides };
}

before(async () => {
  assert.match(new URL(test_uri).pathname, /_test$/);
  await mongoose.connect(test_uri, { serverSelectionTimeoutMS: 12000, autoIndex: false });
  const geography = await test_geography();
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.connection.db.collection('counters').deleteMany({ _id: { $in: ['purchase_order', 'stock_receipt', 'inventory_batch'] } });
  await seed_menus();
  await seed_master_data();
  const menus = await Menu.find({ url: { $ne: null } }).lean();
  const grant = (url) => menus.find((menu) => menu.url === url)._id;
  const hash = createHash('md5').update(password).digest('hex');
  await Admin.create([
    { name: 'Day 08 Owner', type: 0, can_view_all_regions: true, email_normalized: 'receiving-owner@example.test', password: hash },
    { name: 'Day 08 Reader', type: 1, ...geography, email_normalized: 'receiving-reader@example.test', password: hash,
      url_array: ['/purchase_order_list', '/stock_receipt_list', '/stock_overview', '/inventory_batch_list'].map(grant), additional_url_array: [grant('/purchase_order_details')] },
    { name: 'Day 08 Receiver', type: 1, ...geography, email_normalized: 'receiving-clerk@example.test', password: hash, additional_url_array: [grant('/receive_stock')] },
  ]);
  owner = await sign_in('receiving-owner@example.test');
  reader = await sign_in('receiving-reader@example.test');
  receiver = await sign_in('receiving-clerk@example.test');

  city = await City.findOne({ code: 'MGQ' });
  city.set(geography);
  city.storage_types = [{ name: 'Packing Area' }, { name: 'Inspection Bay' }, { name: 'Disabled Dock', is_active: false }];
  city.procurement_settings = [
    { name: 'Transport', code: 'TRANSPORT', operation: 0, calculation_type: 0, default_amount_cents: 123 },
    { name: 'Discount', code: 'CREDIT', operation: 1, calculation_type: 0, default_amount_cents: 0 },
  ];
  await city.save();
  const other = await City.create({ ...geography, unique_id: 'CITY-BRB', code: 'BRB', name_en: 'Berbera', name_so: 'Berbera', timezone: city.timezone,
    storage_types: [{ name: 'Far Dock' }], procurement_settings: [] });
  const warehouse = await Warehouse.create({ ...geography, name: 'Receiving Warehouse', code: 'WRH-20', city_id: city._id });
  const outside = await Warehouse.create({ ...geography, name: 'Outside Warehouse', code: 'WRH-21', city_id: other._id });
  ids.warehouse = String(warehouse._id);
  const zones = await StorageZone.create([
    { warehouse_id: warehouse._id, name: 'Packing Zone', code: 'STR-20', storage_type_id: city.storage_types[0]._id },
    { warehouse_id: warehouse._id, name: 'Inspection Zone', code: 'STR-21', storage_type_id: city.storage_types[1]._id },
    { warehouse_id: warehouse._id, name: 'Disabled Zone', code: 'STR-22', storage_type_id: city.storage_types[2]._id },
    { warehouse_id: warehouse._id, name: 'Inactive Zone', code: 'STR-23', storage_type_id: city.storage_types[0]._id, is_active: false },
    { warehouse_id: outside._id, name: 'Outside Zone', code: 'STR-24', storage_type_id: other.storage_types[0]._id },
    { warehouse_id: warehouse._id, name: 'Wrong Type Zone', code: 'STR-25', storage_type_id: other.storage_types[0]._id },
  ]);
  await StorageZone.updateMany({}, { $set: geography });
  for (const [index, key] of ['accept', 'hold', 'disabled', 'inactive', 'outside', 'wrong_type'].entries()) ids[key] = String(zones[index]._id);
  ids.supplier = String((await Supplier.create({ unique_id: 'SUP-DAY08', name: 'Receiving Supplier', supplier_type: 0, contact_name: 'Fadumo',
    location: 'Mogadishu', phone: '252610000000', city_ids: [city._id] }))._id);
  const category = await Category.findOne({ name_en: 'Vegetables' });
  ids.kg = String((await Unit.findOne({ code: 'KG' }))._id);
  const pcs = await Unit.findOne({ code: 'PCS' });
  ids.box = String((await Unit.create({ name_en: 'Box', name_so: 'Sanduuq', code: 'BOX', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: 1 }))._id);
  ids.mango = String((await Product.create({ sku: 'RECEIVE-MANGO', name_en: 'Mango', name_so: 'Cambe', category_id: category._id,
    selling_unit_id: pcs._id, minimum_qty_base: 1, increment_qty_base: 1, low_stock_threshold_base: 50, allow_no_expiry: true }))._id);
  ids.potato = String((await Product.create({ sku: 'RECEIVE-POTATO', name_en: 'Potato', name_so: 'Baradho', category_id: category._id,
    selling_unit_id: ids.kg, minimum_qty_base: 500, increment_qty_base: 500 }))._id);
  sample = await purchase([mango('5', '6.00')]);
});

after(async () => {
  if (mongoose.connection.readyState !== 1) return;
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.connection.db.collection('counters').deleteMany({ _id: { $in: ['purchase_order', 'stock_receipt', 'inventory_batch'] } });
  await mongoose.disconnect();
});

test('partial receipts separate purchase units from actual stock and expose traceable read pages', async () => {
  assert.equal(await InventoryBatch.countDocuments(), 0);
  assert.equal(await StockMovement.countDocuments(), 0);
  await owner.agent.get('/purchase_order_list').expect(200).expect(/action="\/receive_stock"/);
  await open(owner, '/purchase_order_details', sample._id).expect(200).expect(/Receive Stock/);
  await open(owner, '/receive_stock', sample._id).expect(200).expect(/Remaining Qty/).expect(/Packing Zone/)
    .expect((res) => assert.doesNotMatch(res.text, /Disabled Zone|Inactive Zone|Outside Zone|Wrong Type Zone/));

  const receipt_1 = await post(owner, '/confirm_stock_receiving', receiving(sample, [
    line(sample.items[0], '3', '30', '28', { hold_quantity: '1', rejected_quantity: '1', hold_storage_zone_id: ids.hold, quality_notes: 'One bruised and one under inspection.' }),
  ])).expect(201);
  assert.equal(receipt_1.body.data.unique_id, 'SR-1');
  const partial = await PurchaseOrder.findById(sample._id).lean();
  assert.equal(partial.status, 2);
  assert.equal(partial.items[0].received_purchase_quantity_base, 3);
  assert.equal(partial.receipt_count, 1);
  await open(owner, '/receive_stock', sample._id).expect(200).expect(/2 BOX/);
  await post(owner, '/cancel_purchase_order', { id: String(sample._id), revision: partial.revision, reason: 'Test cancellation' }).expect(409);
  const receipt_2 = await post(owner, '/confirm_stock_receiving', receiving(partial, [line(partial.items[0], '2', '20', '20')])).expect(201);
  assert.equal(receipt_2.body.data.unique_id, 'SR-2');
  const finished = await PurchaseOrder.findById(sample._id).lean();
  assert.equal(finished.status, 3);
  assert.equal(finished.receipt_count, 2);
  assert.equal(finished.items[0].received_purchase_quantity_base, 5);
  assert.equal(finished.items[0].accepted_quantity_base, 48);
  assert.equal(finished.items[0].hold_quantity_base, 1);
  assert.equal(finished.items[0].rejected_quantity_base, 1);
  assert.equal(finished.items[0].actual_received_quantity_base, 50);
  assert.equal(finished.total_amount_cents, 3000);
  await post(owner, '/confirm_stock_receiving', receiving(finished, [line(finished.items[0], '1', '10', '10')])).expect(409);
  await open(owner, '/receive_stock', finished._id).expect(409);
  await post(owner, '/cancel_purchase_order', { id: String(sample._id), revision: finished.revision, reason: 'Test cancellation' }).expect(409);
  await open(owner, '/purchase_order_details', sample._id).expect(200).expect(/Outstanding Purchase Qty/).expect(/SR-2/).expect(/48 PCS/);
  const receipts = await StockReceipt.find({ purchase_order_id: sample._id }).sort('unique_id').lean();
  assert.deepEqual(receipts.map((receipt) => receipt.items[0].allocated_cost_cents), [1800, 1200]);
  assert.deepEqual([receipts[0].items[0].accepted_cost_cents, receipts[0].items[0].hold_cost_cents, receipts[0].items[0].rejected_cost_cents], [1680, 60, 60]);
  const batches = await InventoryBatch.find({ purchase_order_id: sample._id }).sort('unique_id').lean();
  assert.deepEqual(batches.map((batch) => [batch.unique_id, batch.quantity_on_hand_base, batch.quality_status]), [['BCH-1', 28, 0], ['BCH-2', 1, 1], ['BCH-3', 20, 0]]);
  assert.equal(String(batches[1].storage_zone_id), ids.hold);
  assert.ok(batches.every((batch) => batch.reserved_quantity_base === 0));
  const movements = await StockMovement.find({ reference_id: { $in: receipts.map((receipt) => receipt._id) } }).sort('unique_id').lean();
  assert.deepEqual(movements.map((movement) => [movement.quantity_before_base, movement.quantity_after_base]), [[0, 28], [0, 1], [0, 20]]);
  assert.equal(await ActivityLog.countDocuments({ action: 'stock_receipt_discrepancy_recorded', target_id: receipts[0]._id }), 1);

  await owner.agent.get('/stock_receipt_list').query({ q: 'SR-1', search_by: 'unique_id', status: '0', from_date: '2025-01-03', to_date: '2025-01-03' })
    .expect(200).expect(/SR-1/).expect((res) => assert.doesNotMatch(res.text, /<td[^>]*>SR-2<\/td>/));
  await open(owner, '/stock_receipt_details', receipts[0]._id).expect(200).expect(/BCH-1, BCH-2/).expect(/One bruised/).expect(/\$18.00/);
  await open(owner, '/inventory_batch_details', batches[0]._id).expect(200).expect(/Stock Movements/).expect(/MV-1/).expect(/\$0.60/);
  await owner.agent.get('/inventory_batch_list').query({ quality_status: '1', city_id: String(city._id), warehouse_id: ids.warehouse })
    .expect(200).expect(/BCH-2/).expect(/On Hold/).expect((res) => assert.doesNotMatch(res.text, /BCH-1/));
  await owner.agent.get('/stock_overview').query({ product_id: ids.mango }).expect(200).expect(/49 PCS/).expect(/48 PCS/).expect(/Low Stock/)
    .expect(/3 without expiry/).expect(/\$29.40/).expect(/action="\/inventory_batch_list"/);
});

test('receiving validates statuses, quantity units, balances, locations, dates and quality notes', async () => {
  const draft = await purchase([mango('1', '1.00')], { intent: 'draft' });
  const cancelled = await purchase([mango('1', '1.00')]);
  await post(owner, '/cancel_purchase_order', { id: String(cancelled._id), revision: cancelled.revision, reason: 'Supplier cancelled' }).expect(200);
  for (const order of [draft, cancelled]) {
    await open(owner, '/receive_stock', order._id).expect(409);
    await post(owner, '/confirm_stock_receiving', receiving(order, [line(order.items[0], '1', '10', '10')])).expect(409);
  }
  const order = await purchase([mango('5', '6.00'), potato('26', '1.00')]);
  const base = line(order.items[0], '5', '48', '43', { hold_quantity: '3', rejected_quantity: '2', hold_storage_zone_id: ids.hold, quality_notes: 'Short by two; bruising noted.' });
  const count = await StockReceipt.countDocuments();
  for (const invalid of [
    { received_purchase_quantity: '6' }, { received_purchase_quantity: '1.25' }, { actual_quantity: '48.5' }, { accepted_quantity: '44' }, { quality_notes: '' },
    { purchase_order_item_id: String(new mongoose.Types.ObjectId()) }, { purchase_order_item_id: 'invalid' },
    { harvest_date: '2025-01-04' }, { expiry_date: '2025-01-02' }, { expiry_date: '2025-01-99' },
    { accepted_storage_zone_id: ids.outside }, { hold_storage_zone_id: ids.disabled }, { accepted_storage_zone_id: ids.inactive },
    { accepted_storage_zone_id: ids.wrong_type }, { accepted_storage_zone_id: '' },
  ]) await post(owner, '/confirm_stock_receiving', receiving(order, [{ ...base, ...invalid }])).expect(400);
  await post(owner, '/confirm_stock_receiving', receiving(order, [base, base])).expect(400);
  await post(owner, '/confirm_stock_receiving', receiving(order, [base], '2024-12-31T10:30')).expect(400);
  await post(owner, '/confirm_stock_receiving', receiving(order, [line(order.items[1], '25.2351', '25.2351', '25.2351')])).expect(400);
  assert.equal(await StockReceipt.countDocuments(), count);
  const saved = await post(owner, '/confirm_stock_receiving', receiving(order, [
    base, line(order.items[1], '25.235', '25.235', '25.235', { expiry_date: '2025-01-05', harvest_date: '2025-01-02' }),
  ])).expect(201);
  const receipt = await StockReceipt.findById(saved.body.data.id).lean();
  assert.equal(receipt.items[0].quantity_variance_base, -2);
  assert.equal(receipt.items[1].accepted_quantity_base, 25235);
  assert.equal(receipt.items[1].quantity_variance_base, 0);
  const batch = await InventoryBatch.findOne({ product_id: ids.potato, stock_receipt_id: receipt._id }).lean();
  assert.equal(batch.quantity_on_hand_base, 25235);
  await owner.agent.get('/inventory_batch_list').query({ expiry: 'expired', product_id: ids.potato }).expect(200)
    .expect(/25.235 KG/).expect(/0 KG/).expect(/Expired/);
  await owner.agent.get('/stock_overview').query({ product_id: ids.potato }).expect(200).expect(/25.235 KG/).expect(/0 KG/);

  await StorageZone.updateOne({ _id: ids.accept }, { $set: { is_active: false } });
  await open(owner, '/inventory_batch_details', (await InventoryBatch.findOne({ unique_id: 'BCH-1' }))._id).expect(200)
    .expect(/Available<\/dt><dd[^>]*>0 PCS/);
  await StorageZone.updateOne({ _id: ids.accept }, { $set: { is_active: true } });
  await City.updateOne({ _id: city._id, 'storage_types._id': city.storage_types[0]._id }, { $set: { 'storage_types.$.is_active': false } });
  await open(owner, '/inventory_batch_details', (await InventoryBatch.findOne({ unique_id: 'BCH-1' }))._id).expect(200)
    .expect(/Available<\/dt><dd[^>]*>28 PCS/);
  await post(owner, '/confirm_stock_receiving', receiving(await PurchaseOrder.findById(order._id).lean(), [line(order.items[1], '0.765', '0.765', '0.765')])).expect(400);
  await City.updateOne({ _id: city._id, 'storage_types._id': city.storage_types[0]._id }, { $set: { 'storage_types.$.is_active': true } });
  const rest = await PurchaseOrder.findById(order._id).lean();
  const remainder = await post(owner, '/confirm_stock_receiving', receiving(rest, [
    line(rest.items[1], '0.765', '0.765', '0.765', { expiry_date: '2099-01-05' }),
  ])).expect(201);
  await InventoryBatch.updateOne({ stock_receipt_id: remainder.body.data.id }, { $set: { reserved_quantity_base: 15 } });
  await owner.agent.get('/stock_overview').query({ product_id: ids.potato }).expect(200)
    .expect(/26 KG/).expect(/0.75 KG/).expect(/0.015 KG/).expect(/2099-01-05/);
});

test('historical purchase and charge snapshots allocate every cent over multiple items and receipts', async () => {
  const order = await purchase([mango('3', '20.00'), potato('4', '10.00')], { total_charge: 1107, discount: 107 });
  assert.equal(order.total_amount_cents, 11000);
  await City.updateOne({ _id: city._id }, { $inc: { procurement_revision: 1 }, $set: { 'procurement_settings.0.default_amount_cents': 99000 } });
  await post(owner, '/save_product_price', { product_id: ids.mango, city_id: String(city._id), retail_price: '99.00', wholesale_price: '99.00', change_reason: 'Independent selling price' }).expect(201);
  await post(owner, '/confirm_stock_receiving', receiving(order, [line(order.items[0], '1', '10', '10'), line(order.items[1], '1', '1', '1')])).expect(201);
  const current = await PurchaseOrder.findById(order._id).lean();
  await post(owner, '/confirm_stock_receiving', receiving(current, [line(current.items[0], '2', '20', '20'), line(current.items[1], '3', '3', '3')])).expect(201);
  const receipt_items = (await StockReceipt.find({ purchase_order_id: order._id }).sort('_id').lean()).map((receipt) => receipt.items);
  assert.deepEqual(receipt_items.map((items) => items.map((item) => item.allocated_cost_cents)), [[2200, 1100], [4400, 3300]]);
  assert.equal(receipt_items.flat().reduce((total, item) => total + item.allocated_cost_cents, 0), 11000);
  assert.equal((await PurchaseOrder.findById(order._id).lean()).total_amount_cents, 11000);
  const odd = await purchase([mango('3', '0.00')], { total_charge: 2 });
  const first = await post(owner, '/confirm_stock_receiving', receiving(odd, [line(odd.items[0], '1', '0', '0', { quality_notes: 'Empty packaging. Credit pending.' })])).expect(201);
  const item = (await StockReceipt.findById(first.body.data.id).lean()).items[0];
  assert.equal(item.rejected_cost_cents, 1);
  assert.equal(await InventoryBatch.countDocuments({ stock_receipt_id: first.body.data.id }), 0);
  const rest = await PurchaseOrder.findById(odd._id).lean();
  const last = await post(owner, '/confirm_stock_receiving', receiving(rest, [line(rest.items[0], '2', '20', '20')])).expect(201);
  assert.equal((await StockReceipt.findById(last.body.data.id).lean()).items[0].allocated_cost_cents, 1);
});

test('idempotency handles retries, competing receipts and a failed movement write', async () => {
  const order = await purchase([mango('5', '1.00')]);
  const payload = receiving(order, [line(order.items[0], '2', '20', '20')]);
  const repeated = await Promise.all([post(owner, '/confirm_stock_receiving', payload), post(owner, '/confirm_stock_receiving', payload)]);
  assert.deepEqual(repeated.map((res) => res.status).sort(), [200, 201]);
  assert.equal(repeated[0].body.data.id, repeated[1].body.data.id);
  await post(owner, '/confirm_stock_receiving', { ...payload, notes: 'Changed retry.' }).expect(409);
  const partial = await PurchaseOrder.findById(order._id).lean();
  const competing = await Promise.all([
    post(owner, '/confirm_stock_receiving', receiving(partial, [line(partial.items[0], '3', '30', '30')])),
    post(owner, '/confirm_stock_receiving', receiving(partial, [line(partial.items[0], '2', '20', '20')])),
  ]);
  assert.deepEqual(competing.map((res) => res.status).sort(), [201, 409]);
  assert.equal(await StockReceipt.countDocuments({ purchase_order_id: order._id }), 2);
  assert.equal(await InventoryBatch.countDocuments({ purchase_order_id: order._id }), 2);

  const rollback_order = await purchase([mango('1', '1.00')]);
  const rollback_payload = receiving(rollback_order, [line(rollback_order.items[0], '1', '10', '10')]);
  const counters = mongoose.connection.db.collection('counters');
  const batch_counter = await counters.findOne({ _id: 'inventory_batch' });
  const receipt_counter = await counters.findOne({ _id: 'stock_receipt' });
  const fake = await StockMovement.collection.insertOne({
    unique_id: 'MV-' + (batch_counter.sequence + 1), batch_id: new mongoose.Types.ObjectId(), reference_id: new mongoose.Types.ObjectId(),
  });
  try {
    await post(owner, '/confirm_stock_receiving', rollback_payload).expect(500);
    assert.equal(await StockReceipt.countDocuments({ purchase_order_id: rollback_order._id }), 0);
    assert.equal(await InventoryBatch.countDocuments({ purchase_order_id: rollback_order._id }), 0);
    const unchanged = await PurchaseOrder.findById(rollback_order._id).lean();
    assert.equal(unchanged.status, 1);
    assert.equal(unchanged.receipt_count, 0);
    assert.equal(unchanged.revision, rollback_order.revision);
    assert.equal(await ActivityLog.countDocuments({ action: 'purchase_order_received_stock', target_id: rollback_order._id }), 0);
    assert.deepEqual(await counters.findOne({ _id: 'stock_receipt' }), receipt_counter);
    assert.deepEqual(await counters.findOne({ _id: 'inventory_batch' }), batch_counter);
  } finally {
    await StockMovement.collection.deleteOne({ _id: fake.insertedId });
  }
  const retried = await post(owner, '/confirm_stock_receiving', rollback_payload).expect(201);
  assert.equal(await InventoryBatch.countDocuments({ stock_receipt_id: retried.body.data.id }), 1);
  assert.equal(await StockMovement.countDocuments({ reference_id: retried.body.data.id }), 1);
});

test('legacy purchase lines keep stable IDs once received and inventory routes enforce independent grants and CSRF', async () => {
  const order = await purchase([mango('2', '1.00')]);
  await PurchaseOrder.collection.updateOne({ _id: order._id }, { $unset: { 'items.0._id': '', 'items.0.selling_unit_id': '',
    'items.0.selling_unit_type': '', 'items.0.selling_conversion_factor': '' } });
  const first = await open(receiver, '/receive_stock', order._id).expect(200);
  const stable_id = first.text.match(/js_receive_item" data-id="([a-f0-9]{24})"/)[1];
  const second = await open(receiver, '/receive_stock', order._id).expect(200);
  assert.ok(second.text.includes('data-id="' + stable_id + '"'));
  const payload = receiving(order, [line({ _id: stable_id }, '1', '10', '10')]);
  await open(reader, '/receive_stock', order._id).expect(403);
  await post(reader, '/confirm_stock_receiving', payload).expect(403);
  await reader.agent.get('/purchase_order_list').expect(200).expect((res) => assert.doesNotMatch(res.text, /action="\/receive_stock"/));
  await receiver.agent.post('/confirm_stock_receiving').send(payload).expect(403);
  await owner.agent.post('/receive_stock').type('form').send({ id: String(order._id) }).expect(403);
  await owner.agent.get('/receive_stock').query({ id: String(order._id) }).expect(404);
  await open(owner, '/receive_stock', 'not-an-objectid').expect(404);
  await post(owner, '/confirm_stock_receiving', { ...payload, id: 'invalid' }).expect(400);
  const created = await post(receiver, '/confirm_stock_receiving', payload).expect(201);
  const saved = await PurchaseOrder.findById(order._id).lean();
  assert.equal(String(saved.items[0]._id), stable_id);
  assert.equal(String((await StockReceipt.findById(created.body.data.id).lean()).items[0].purchase_order_item_id), stable_id);
  await open(owner, '/purchase_order_details', order._id).expect(200).expect(/10 PCS/);
  await open(receiver, '/stock_receipt_details', created.body.data.id).expect(403);
  await open(reader, '/inventory_batch_details', (await InventoryBatch.findOne())._id).expect(403);
  await reader.agent.get('/stock_overview').expect(200);
  await receiver.agent.get('/stock_overview').expect(403);
  await owner.agent.post('/stock_receipt_details').type('form').send({ id: created.body.data.id }).expect(403);
  await owner.agent.get('/stock_receipt_details').query({ id: created.body.data.id }).expect(404);
  await open(owner, '/inventory_batch_details', 'invalid').expect(404);
  await request(app).get('/inventory_batch_list').expect(302);
});
