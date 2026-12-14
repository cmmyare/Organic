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
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { InventoryOperation } from '../../shared/models/inventory_operation.js';
import { Menu } from '../../shared/models/menu.js';
import { Product } from '../../shared/models/product.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { Region } from '../../shared/models/region.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { select_fefo_batches } from '../../shared/services/inventory.js';
import { utc_to_business_input } from '../../shared/utils/business_time.js';
import { regional_context } from '../../shared/utils/regional_scope.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';
import { test_geography } from './geography_fixture.js';

const uri = new URL(process.env.TEST_MONGO_URI ?? get_config().MONGO_URI);
if (process.env.TEST_MONGO_URI) assert.match(uri.pathname, /_test$/);
uri.pathname = `/origin_inventory_${randomUUID().slice(0, 8)}_test`;
const app = create_admin_app({ logger: create_logger({ name: 'inventory-test', level: 'silent' }), session_secret: 'x'.repeat(40), session_store: new session.MemoryStore() });
const password = 'inventory-test-password';
const records = {};

async function sign_in(name) {
  const agent = request.agent(app);
  const login = await agent.get('/login').expect(200);
  const _csrf = login.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await agent.post('/login').type('form').send({ email: name + '@inventory.example.test', password, _csrf }).expect(302);
  const dashboard = await agent.get('/dashboard').expect(200);
  return { agent, token: dashboard.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1] };
}

function post(user, path, data) {
  return user.agent.post(path).set('X-CSRF-Token', user.token).set('X-Requested-With', 'XMLHttpRequest').send(data);
}

function open(user, path, id) {
  return user.agent.post(path).type('form').send({ _csrf: user.token, id: String(id) });
}

function submission(batch, values) {
  return { id: String(batch._id), revision: batch.revision ?? 0, idempotency_key: randomUUID(), notes: '', ...values };
}

function city_fields(city) {
  return { id: String(city._id), revision: city.procurement_revision, name_en: city.name_en, name_so: city.name_so, code: city.code,
    timezone: city.timezone, is_active: city.is_active, charges: [] };
}

async function receive(site, quantity, holds = '0', expiry_date = '') {
  const total = Number(quantity) + Number(holds);
  const order_response = await post(records.owner, '/save_purchase_order', { intent: 'confirm', purchase_date: '2025-01-01',
    procurement_revision: site.city.procurement_revision, city_id: site.city._id, warehouse_id: site.warehouse._id, supplier_id: site.supplier._id,
    items: [{ product_id: site.product._id, purchase_unit_id: site.product.selling_unit_id, quantity: String(total), unit_cost: '0.60' }], charges: [] }).expect(201);
  const order = await PurchaseOrder.findById(order_response.body.data.id).lean();
  const result = await post(records.owner, '/confirm_stock_receiving', { id: String(order._id), revision: order.revision, idempotency_key: randomUUID(),
    received_at: '2025-01-03T10:30', items: [{ purchase_order_item_id: order.items[0]._id, received_purchase_quantity: String(total),
      actual_quantity: String(total), accepted_quantity: quantity, hold_quantity: holds, accepted_storage_zone_id: site.source._id,
      hold_storage_zone_id: site.source._id, quality_notes: 'Inspection at receiving', expiry_date }] }).expect(201);
  return InventoryBatch.find({ stock_receipt_id: result.body.data.id }).sort('quality_status').lean();
}

before(async () => {
  assert.match(uri.pathname, /^\/origin_inventory_[a-f0-9]{8}_test$/);
  await mongoose.connect(uri.toString(), { autoIndex: false });
  await InventoryBatch.collection.createIndex({ stock_receipt_id: 1, stock_receipt_item_id: 1, quality_status: 1 }, { unique: true });
  await seed_master_data();
  const indexes = await InventoryBatch.collection.indexes();
  assert.equal(indexes.some((index) => index.name === 'stock_receipt_id_1_stock_receipt_item_id_1_quality_status_1'), false);
  assert.equal(indexes.some((index) => index.unique && index.key.source_operation_id === 1), true);
  await seed_menus();
  const scope = await test_geography();
  const other = await Region.create({ country_id: scope.country_id, unique_id: 'REG-SOUTH', code: 'SOUTH', name_en: 'Southern', name_so: 'Koonfur' });
  const central = await Region.findByIdAndUpdate(scope.region_id, { name_en: 'Central' }).lean();
  const menus = await Menu.find({ url: { $ne: null } }).lean();
  const grants = {};
  for (const menu of menus) grants[menu.url] = menu._id;
  const hash = createHash('md5').update(password).digest('hex');
  await Admin.create([
    { name: 'Inventory Owner', email_normalized: 'owner@inventory.example.test', type: 0, can_view_all_regions: true, password: hash },
    { name: 'Central Admin', email_normalized: 'central@inventory.example.test', type: 0, ...scope, password: hash },
    { name: 'Southern Admin', email_normalized: 'southern@inventory.example.test', type: 0, ...scope, region_id: other._id, password: hash },
    { name: 'Central Reader', email_normalized: 'reader@inventory.example.test', type: 1, ...scope, password: hash,
      url_array: ['/inventory_batch_list', '/stock_overview', '/wastage_list', '/stock_movement_list', '/quality_hold_list'].map((url) => grants[url]) },
  ]);
  for (const role of ['owner', 'central', 'southern', 'reader']) records[role] = await sign_in(role);
  const category = await Category.findOne({ name_en: 'Fruits' });
  const pcs = await Unit.findOne({ code: 'PCS' });
  const kg = await Unit.findOne({ code: 'KG' });
  const [mango, weight] = await Product.create([
    { name_en: 'Mango', name_so: 'Cambe', sku: 'INV-MANGO', category_id: category._id, selling_unit_id: pcs._id, minimum_qty_base: 5, increment_qty_base: 5 },
    { name_en: 'Melon', name_so: 'Qare', sku: 'INV-MELON', category_id: category._id, selling_unit_id: kg._id, minimum_qty_base: 500, increment_qty_base: 500 },
  ]);
  records.weight = weight;
  for (const [key, region, code] of [['east', central, 'CT'], ['south', other, 'ST']]) {
    const location = { country_id: scope.country_id, region_id: region._id };
    const city = await City.create({ ...location, unique_id: 'CITY-' + code, name_en: region.name_en, name_so: region.name_so,
      code, timezone: 'Africa/Mogadishu', storage_types: [{ name: 'Primary' }, { name: 'Alternate' }, { name: 'Closed Type', is_active: false }] });
    const warehouse = await Warehouse.create({ ...location, city_id: city._id, name: region.name_en + ' Warehouse', code: 'WH-' + code });
    const [source, destination, disabled] = await StorageZone.create([
      { ...location, name: 'Source ' + code, code: 'SZ-' + code + '-A', warehouse_id: warehouse._id, storage_type_id: city.storage_types[0]._id },
      { ...location, name: 'Destination ' + code, code: 'SZ-' + code + '-B', warehouse_id: warehouse._id, storage_type_id: city.storage_types[1]._id },
      { ...location, name: 'Disabled ' + code, code: 'SZ-' + code + '-C', warehouse_id: warehouse._id, storage_type_id: city.storage_types[2]._id },
    ]);
    const supplier = await Supplier.create({ unique_id: 'SUP-' + code, name: 'Farm ' + code, supplier_type: 0,
      contact_name: 'Supplier', phone: '+252610000000', location: 'Farm', city_ids: [city._id] });
    records[key] = { city, warehouse, source, destination, disabled, supplier, product: mango };
  }
});

after(async () => {
  if (mongoose.connection.readyState !== 1) return;
  assert.equal('/' + mongoose.connection.name, uri.pathname);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('city inventory settings use one save, keep IDs and reject duplicate names', async () => {
  const { owner, central, southern, east, south } = records;
  await open(central, '/edit_city', east.city._id).expect(200).expect(/Inventory Settings/).expect(/\+ Add Reason/);
  await open(central, '/edit_city', south.city._id).expect(404);
  assert.equal(east.city.adjustment_reasons.length, 0);
  assert.equal(east.city.wastage_reasons.length, 0);
  const adjustment_reasons = [{ name: 'Count difference', is_active: true }, { name: 'Disabled reason', is_active: false }];
  const wastage_reasons = [{ name: 'Spoilage', is_active: true }];
  await post(central, '/update_city_details', { ...city_fields(east.city), adjustment_reasons: [...adjustment_reasons, { name: ' count DIFFERENCE ', is_active: true }] }).expect(400);
  await post(central, '/update_city_details', { ...city_fields(east.city), adjustment_reasons, wastage_reasons, expiry_warning_days: 2, require_wastage_notes: true }).expect(200);
  await post(southern, '/update_city_details', { ...city_fields(south.city), wastage_reasons }).expect(200);
  east.city = await City.findById(east.city._id).lean();
  south.city = await City.findById(south.city._id).lean();
  await open(owner, '/edit_city', east.city._id).expect(200).expect(/Count difference/).expect(/Spoilage/);
  const first = east.city.adjustment_reasons[0];
  adjustment_reasons[0] = { _id: String(first._id), name: 'Physical count', is_active: true };
  adjustment_reasons[1]._id = String(east.city.adjustment_reasons[1]._id);
  await post(central, '/update_city_details', { ...city_fields(east.city), adjustment_reasons }).expect(200);
  east.city = await City.findById(east.city._id).lean();
  assert.equal(String(east.city.adjustment_reasons[0]._id), String(first._id));
  assert.equal(east.city.storage_types.length, 3);
});

test('wastage and adjustments preserve acquisition value, reject unsafe inputs and keep immutable history', async () => {
  const { east, south, central, reader } = records;
  const [original] = await receive(east, '50');
  records.original = original;
  const reason_id = String(east.city.wastage_reasons[0]._id);
  const payload = submission(original, { quantity: '5', reason_id, notes: 'Spoiled in storage', disposal_date: '2025-01-04' });
  await open(central, '/register_wastage', original._id).expect(200).expect(/Calculated Wastage Value/).expect(/Spoilage/);
  await post(reader, '/confirm_wastage', payload).expect(403);
  await central.agent.post('/confirm_wastage').send(payload).expect(403);
  await post(central, '/confirm_wastage', { ...payload, reason_id: String(south.city.wastage_reasons[0]._id) }).expect(400);
  await post(central, '/confirm_wastage', { ...payload, disposal_date: '2099-01-01' }).expect(400);
  await post(central, '/confirm_wastage', { ...payload, notes: '' }).expect(400);
  await post(central, '/confirm_wastage', { ...payload, quantity: '5.5' }).expect(400);
  const wasted = await post(central, '/confirm_wastage', payload).expect(201);
  const repeat = await post(central, '/confirm_wastage', payload).expect(200);
  assert.deepEqual(wasted.body, repeat.body);
  assert.equal(wasted.body.data.unique_id, 'WST-1');
  await post(central, '/confirm_wastage', { ...payload, quantity: '4' }).expect(409);
  let batch = await InventoryBatch.findById(original._id).lean();
  assert.deepEqual([batch.quantity_on_hand_base, batch.remaining_cost_cents], [45, 2700]);
  await open(central, '/wastage_details', wasted.body.data.id).expect(200).expect(/-\$3.00/);
  await post(central, '/update_city_details', { ...city_fields(east.city), wastage_reasons: [] }).expect(409);
  const adjustment_reason = String(east.city.adjustment_reasons[0]._id);
  await open(central, '/adjust_stock', batch._id).expect(200).expect(/Physical count/).expect((response) => assert.doesNotMatch(response.text, /Disabled reason/));
  const adjust = submission(batch, { quantity: '43', reason_id: adjustment_reason });
  await post(central, '/confirm_stock_adjustment', { ...adjust, reason_id: String(east.city.adjustment_reasons[1]._id) }).expect(400);
  await post(central, '/confirm_stock_adjustment', { ...adjust, quantity: '45' }).expect(400);
  await InventoryBatch.updateOne({ _id: batch._id }, { $set: { reserved_quantity_base: 1 } });
  await post(central, '/confirm_stock_adjustment', { ...adjust, quantity: '0' }).expect(400);
  await InventoryBatch.updateOne({ _id: batch._id }, { $set: { reserved_quantity_base: 0 } });
  const adjusted = await post(central, '/confirm_stock_adjustment', adjust).expect(201);
  assert.equal(adjusted.body.data.unique_id, 'ADJ-1');
  await post(central, '/confirm_stock_adjustment', { ...adjust, idempotency_key: randomUUID() }).expect(409);
  batch = await InventoryBatch.findById(original._id).lean();
  assert.deepEqual([batch.quantity_on_hand_base, batch.remaining_cost_cents], [43, 2580]);
  records.adjustment = adjusted.body.data.id;
  records.wastage = wasted.body.data.id;
});

test('partial and full transfers conserve quantity and every cent while preserving receiving references', async () => {
  const { east, south, central, original } = records;
  let batch = await InventoryBatch.findById(original._id).lean();
  const payload = submission(batch, { quantity: '20', destination_zone_id: String(east.destination._id) });
  await open(central, '/transfer_stock', original._id).expect(200).expect(/Destination CT/).expect((response) => assert.doesNotMatch(response.text, /Disabled CT/));
  const location = { country_id: east.city.country_id, region_id: east.city.region_id };
  const other_warehouse = await Warehouse.create({ ...location, city_id: east.city._id, name: 'Central Overflow', code: 'WH-OTHER' });
  const other_zone = await StorageZone.create({ ...location, warehouse_id: other_warehouse._id, name: 'Overflow', code: 'SZ-OTHER', storage_type_id: east.city.storage_types[0]._id });
  for (const zone of [east.source, east.disabled, south.destination, other_zone]) {
    await post(central, '/confirm_storage_transfer', { ...payload, destination_zone_id: String(zone._id) }).expect(400);
  }
  const transfer = await post(central, '/confirm_storage_transfer', payload).expect(201);
  assert.equal(transfer.body.data.unique_id, 'TRF-1');
  const split = await InventoryBatch.find({ stock_receipt_id: original.stock_receipt_id }).sort('unique_id').lean();
  assert.deepEqual(split.map((row) => [row.quantity_on_hand_base, row.remaining_cost_cents]), [[23, 1380], [20, 1200]]);
  const segment = split[1];
  for (const field of ['purchase_order_id', 'stock_receipt_id', 'stock_receipt_item_id', 'supplier_id', 'received_at']) assert.deepEqual(segment[field], original[field]);
  assert.deepEqual(segment.source_batch_id, original._id);
  const full = await post(central, '/confirm_storage_transfer', submission(segment, { quantity: '20', destination_zone_id: String(east.source._id) })).expect(201);
  assert.equal((await InventoryOperation.findById(full.body.data.id)).destination_batch_id.toString(), segment._id.toString());
  const movements = await StockMovement.find({ reference_id: transfer.body.data.id }).sort('movement_type').lean();
  assert.deepEqual(movements.map((row) => [row.movement_type, row.cost_change_cents]), [[4, 1200], [5, -1200]]);
  await open(central, '/stock_movement_details', movements[0]._id).expect(200).expect(/TRF-1/);
  await open(central, '/storage_transfer_details', transfer.body.data.id).expect(200).expect(/Destination CT/);
  await central.agent.get('/stock_overview').expect(200).expect(/43 PCS/).expect(/\$25.80/);
  batch = await InventoryBatch.findById(original._id).lean();
  const positive = submission(batch, { quantity: '25', reason_id: String(east.city.adjustment_reasons[0]._id), added_value: '1.05' });
  await post(central, '/confirm_stock_adjustment', positive).expect(400);
  await post(central, '/confirm_stock_adjustment', { ...positive, valuation_basis: 'Documented acquisition cost' }).expect(201);
  batch = await InventoryBatch.findById(original._id).lean();
  assert.deepEqual([batch.quantity_on_hand_base, batch.remaining_cost_cents], [25, 1485]);
  assert.equal((await StockReceipt.findById(original.stock_receipt_id)).items[0].accepted_quantity_base, 50);
});

test('quality inspection releases approved stock, retains rejected stock and blocks release after expiry', async () => {
  const { east, central } = records;
  const [, hold] = await receive(east, '1', '10', '2099-01-05');
  await central.agent.get('/quality_hold_list').expect(200).expect(/Rejected on Hold/).expect(/10 PCS/);
  await open(central, '/inspect_quality_hold', hold._id).expect(200).expect(/Remaining Uninspected/);
  const payload = submission(hold, { approved_quantity: '8', rejected_quantity: '2', notes: 'Two damaged mangoes', destination_zone_id: String(east.destination._id) });
  const saved = await post(central, '/confirm_quality_inspection', payload).expect(201);
  const inspection = await InventoryOperation.findById(saved.body.data.id).lean();
  const held = await InventoryBatch.findById(hold._id).lean();
  const accepted = await InventoryBatch.findById(inspection.destination_batch_id).lean();
  assert.deepEqual([held.quantity_on_hand_base, held.rejected_quantity_base, held.remaining_cost_cents, accepted.quantity_on_hand_base, accepted.remaining_cost_cents], [2, 2, 120, 8, 480]);
  assert.deepEqual([accepted.expiry_date, accepted.stock_receipt_item_id, accepted.quality_status], [hold.expiry_date, hold.stock_receipt_item_id, 0]);
  await open(central, '/quality_inspection_details', inspection._id).expect(200).expect(/Two damaged mangoes/);
  await central.agent.get('/quality_inspection_list').expect(200).expect(/8 PCS/).expect(/2 PCS/);
  await post(central, '/confirm_quality_inspection', { ...payload, revision: held.revision, idempotency_key: randomUUID(), approved_quantity: '1', rejected_quantity: '0' }).expect(400);
  await post(central, '/confirm_wastage', submission(held, { quantity: '2', notes: 'Destroyed', reason_id: String(east.city.wastage_reasons[0]._id), disposal_date: '2025-01-04' })).expect(201);
  assert.deepEqual(await InventoryBatch.findById(hold._id).select('quantity_on_hand_base remaining_cost_cents status -_id').lean(), { quantity_on_hand_base: 0, remaining_cost_cents: 0, status: 1 });
  const [, expired] = await receive(east, '1', '2', '2025-01-04');
  await post(central, '/confirm_quality_inspection', submission(expired, { approved_quantity: '1', rejected_quantity: '0', notes: 'Expired', destination_zone_id: String(east.destination._id) })).expect(400);
  await central.agent.get('/expiry_monitoring').query({ expiry: 'expired' }).expect(200).expect(/2025-01-04/).expect(/Expired/);
});

test('whole grams, expiry at the city boundary, explicit undated policy and regional FEFO ordering', async () => {
  const { owner, east, south, central, weight } = records;
  const weight_site = { ...east, product: weight };
  const [weight_batch] = await receive(weight_site, '1', '0', '2030-08-21');
  await post(central, '/confirm_stock_adjustment', submission(weight_batch, { quantity: '999.5', reason_id: String(east.city.adjustment_reasons[0]._id) })).expect(400);
  await post(central, '/confirm_stock_adjustment', submission(weight_batch, { quantity: '999', reason_id: String(east.city.adjustment_reasons[0]._id) })).expect(201);
  const [first] = await receive(weight_site, '1', '0', '2030-08-20');
  const [second] = await receive(weight_site, '1', '0', '2030-08-20');
  const [undated] = await receive(weight_site, '1');
  const [foreign] = await receive({ ...south, product: weight }, '1', '0', '2030-08-20');
  const scope = { global: false, country_id: east.city.country_id, region_id: east.city.region_id };
  const filter = { product_id: weight._id, city_id: east.city._id, warehouse_id: east.warehouse._id, now: new Date('2030-08-20T20:59:59.999Z') };
  const ids = async (values) => (await regional_context.run(scope, () => select_fefo_batches(values))).map((row) => row.unique_id);
  assert.deepEqual(await ids(filter), [first.unique_id, second.unique_id, weight_batch.unique_id]);
  assert.deepEqual(await ids({ ...filter, now: new Date('2030-08-20T21:00:00.000Z') }), [weight_batch.unique_id]);
  assert.deepEqual(await ids({ ...filter, city_id: foreign.city_id, warehouse_id: foreign.warehouse_id }), []);
  await Product.updateOne({ _id: weight._id }, { $set: { allow_no_expiry: true } });
  assert.deepEqual(await ids(filter), [first.unique_id, second.unique_id, weight_batch.unique_id, undated.unique_id]);
  await open(central, '/inventory_batch_details', foreign._id).expect(404);
  await open(owner, '/inventory_batch_details', foreign._id).expect(200);
});

test('regional access, concurrent deductions and failed movements leave consistent balances', async () => {
  const { east, south, central, southern, reader, original, wastage } = records;
  const [foreign] = await receive(south, '5');
  const reason_id = String(east.city.wastage_reasons[0]._id);
  const form = { quantity: '3', reason_id, notes: 'Disposal check', disposal_date: '2025-01-04' };
  await post(central, '/confirm_wastage', submission(foreign, { ...form, country_id: east.city.country_id, region_id: east.city.region_id })).expect(404);
  await open(southern, '/wastage_details', wastage).expect(404);
  await reader.agent.get('/wastage_list').expect(200).expect(/WST-1/).expect((response) => assert.doesNotMatch(response.text, /Register Wastage|Southern/));
  await southern.agent.get('/wastage_list').expect(200).expect(/0 records/);
  await open(reader, '/register_wastage', original._id).expect(403);
  const [batch] = await receive(east, '5');
  const results = await Promise.all([post(central, '/confirm_wastage', submission(batch, form)), post(central, '/confirm_wastage', submission(batch, form))]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  const remainder = await InventoryBatch.findById(batch._id).lean();
  assert.equal(remainder.quantity_on_hand_base, 2);
  const counters = mongoose.connection.db.collection('counters');
  const before = await counters.findOne({ _id: 'wastage' });
  const fake = await StockMovement.collection.insertOne({ unique_id: 'MV-WST-' + (before.sequence + 1) + '-1', batch_id: new mongoose.Types.ObjectId() });
  const body = submission(remainder, { ...form, quantity: '2' });
  try {
    await post(central, '/confirm_wastage', body).expect(500);
    assert.equal(await InventoryOperation.countDocuments({ batch_id: batch._id }), 1);
    assert.equal((await InventoryBatch.findById(batch._id)).remaining_cost_cents, 120);
    assert.deepEqual(await counters.findOne({ _id: 'wastage' }), before);
  } finally {
    await StockMovement.collection.deleteOne({ _id: fake.insertedId });
  }
  const saved = await post(central, '/confirm_wastage', body).expect(201);
  assert.equal(await ActivityLog.countDocuments({ target_id: saved.body.data.id, action: 'wastage_confirmed', region_id: east.city.region_id }), 1);
  assert.equal((await InventoryBatch.findById(batch._id)).remaining_cost_cents, 0);
  await central.agent.get('/stock_movement_list').query({ q: saved.body.data.unique_id }).expect(200).expect(/Wastage/);
  await reader.agent.get('/stock_adjustment_list').expect(403);
});

test('city expiry warnings and disabling previously used reasons take effect without rewriting history', async () => {
  const { central, east, wastage } = records;
  const tomorrow = utc_to_business_input(new Date(Date.now() + 86400000), east.city.timezone).slice(0, 10);
  const [batch] = await receive(east, '3', '0', tomorrow);
  await open(central, '/inventory_batch_details', batch._id).expect(200).expect(/Expiring Soon/);
  const reason = east.city.wastage_reasons[0];
  await post(central, '/update_city_details', { ...city_fields(east.city), expiry_warning_days: 0,
    wastage_reasons: [{ _id: String(reason._id), name: 'Spoilage renamed', is_active: false }] }).expect(200);
  east.city = await City.findById(east.city._id).lean();
  await open(central, '/inventory_batch_details', batch._id).expect(200).expect(/Expiry Status<\/dt><dd[^>]*>Valid/);
  await open(central, '/register_wastage', batch._id).expect(200).expect(/Configure an active reason/);
  await post(central, '/confirm_wastage', submission(batch, { quantity: '1', reason_id: String(reason._id), notes: 'Spoiled', disposal_date: '2025-01-04' })).expect(400);
  await open(central, '/wastage_details', wastage).expect(200).expect(/>Spoilage</);
});
