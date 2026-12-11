// Day 04/05: categories, units, warehouses, storage zones, products; Sub Admin access, CSRF, menus, activity logs.
// Runs against the organic_test database with an in-memory session store. Tests run in order and share data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import session from 'express-session';
import { createHash } from 'node:crypto';
import { get_config } from '../../shared/config/env.js';
import { create_logger } from '../../shared/config/logger.js';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { Category } from '../../shared/models/category.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Product } from '../../shared/models/product.js';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';

const logger = create_logger({ name: 'test', level: 'silent' });
const password = 'correct-horse-battery-staple';
const owner_email = 'catalog-owner@origin.test';
const clerk_email = 'catalog-clerk@origin.test';
const models = [Admin, Menu, ActivityLog, City, Category, Unit, Warehouse, StorageZone, Product];

const test_uri = process.env.TEST_MONGO_URI || (() => {
  const url = new URL(get_config().MONGO_URI);
  url.pathname = '/organic_test';
  return url.toString();
})();

const app = create_admin_app({ logger, session_store: new session.MemoryStore(), session_secret: 'x'.repeat(40) });
const ids = {};

function csrf_from(html) {
  return html.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
}

async function sign_in(email) {
  const agent = request.agent(app);
  const page = await agent.get('/login');
  await agent.post('/login').type('form').send({ _csrf: csrf_from(page.text), email, password });
  const dashboard = await agent.get('/dashboard');
  assert.equal(dashboard.status, 200, `sign in as ${email}`);
  return { agent, csrf: csrf_from(dashboard.text) };
}

function post_json(signed_in, url, body) {
  return signed_in.agent.post(url).set('X-Requested-With', 'XMLHttpRequest').set('X-CSRF-Token', signed_in.csrf).send(body);
}

before(async () => {
  assert.match(new URL(test_uri).pathname, /_test$/, 'tests must run against a *_test database');
  await mongoose.connect(test_uri, { serverSelectionTimeoutMS: 15_000, autoIndex: false });
  await Promise.all(models.map((model) => model.deleteMany({})));
  await Promise.all(models.map((model) => model.syncIndexes()));
  const hashed = createHash('md5').update(password).digest('hex');
  await Admin.create({ name: 'Catalog Owner', email_normalized: owner_email, password: hashed, type: 0 });
  await seed_menus();
  for (const menu of await Menu.find({ url: { $ne: null } }).select('url').lean()) ids[menu.url] = menu._id;
  await Admin.create({ name: 'Catalog Clerk', email_normalized: clerk_email, password: hashed, type: 1, url_array: [ids['/category_list']] });
});

after(async () => {
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.disconnect();
});

test('master data seed is idempotent: Fruits, Vegetables, PCS, KG and no Fish', async () => {
  assert.deepEqual(await seed_master_data(), { created: 5, total: 5 });
  assert.deepEqual(await seed_master_data(), { created: 0, total: 5 });
  const names = (await Category.find({}).select('name_en').lean()).map((category) => category.name_en).sort();
  assert.deepEqual(names, ['Fruits', 'Vegetables']);
  const kg = await Unit.findOne({ code: 'KG' }).lean();
  assert.equal(kg.unit_type, 'WEIGHT');
  assert.equal(kg.base_unit, 'gram');
  assert.equal(kg.conversion_factor, 1000);
  const pcs = await Unit.findOne({ code: 'PCS' }).lean();
  assert.equal(pcs.unit_type, 'COUNT');
  assert.equal(pcs.allow_decimal, false);
  ids.city = String((await City.findOne({ code: 'MGQ' }).lean())._id);
  ids.fruits = String((await Category.findOne({ name_en: 'Fruits' }).lean())._id);
  ids.vegetables = String((await Category.findOne({ name_en: 'Vegetables' }).lean())._id);
  ids.kg = String(kg._id);
  ids.pcs = String(pcs._id);
});

test('new pages require a session', async () => {
  for (const url of ['/category_list', '/unit_list', '/warehouse_list', '/storage_zone_list', '/product_list', '/add_product']) {
    const res = await request(app).get(url);
    assert.equal(res.status, 302, url);
    assert.equal(res.headers.location, '/login');
  }
  const ajax = await request(app).post('/save_category_details').set('X-Requested-With', 'XMLHttpRequest').send({});
  assert.ok([401, 403].includes(ajax.status), 'AJAX without session is refused');
});

test('category creation, editing, case-insensitive duplicate names and status', async () => {
  const owner = await sign_in(owner_email);
  const created = await post_json(owner, '/save_category_details', { name_en: 'Herbs', name_so: 'Geedo', sort_order: '3', is_active: true });
  assert.equal(created.status, 201);
  ids.herbs = created.body.data.id;

  const duplicate = await post_json(owner, '/save_category_details', { name_en: '  fruits ', name_so: 'Something' });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.name_en);
  const duplicate_so = await post_json(owner, '/save_category_details', { name_en: 'Leaves', name_so: 'GEEDO' });
  assert.equal(duplicate_so.status, 400);
  assert.ok(duplicate_so.body.error.fields.name_so);
  const missing = await post_json(owner, '/save_category_details', { name_en: '', name_so: '', sort_order: '-1' });
  assert.deepEqual(Object.keys(missing.body.error.fields).sort(), ['name_en', 'name_so', 'sort_order']);

  const edit_page = await owner.agent.post('/edit_category').type('form').send({ _csrf: owner.csrf, id: ids.herbs });
  assert.equal(edit_page.status, 200);
  assert.match(edit_page.text, /value="Herbs"/);
  const rename_clash = await post_json(owner, '/update_category_details', { id: ids.herbs, name_en: 'VEGETABLES', name_so: 'Geedo' });
  assert.equal(rename_clash.status, 400);
  const renamed = await post_json(owner, '/update_category_details', { id: ids.herbs, name_en: 'Fresh   Herbs', name_so: 'Geedo', sort_order: '4' });
  assert.equal(renamed.status, 200);
  const herbs = await Category.findById(ids.herbs).lean();
  assert.equal(herbs.name_en, 'Fresh Herbs');
  assert.deepEqual(Object.keys(herbs).filter((key) => key.startsWith('name_')).sort(), ['name_en', 'name_so']);

  assert.equal((await post_json(owner, '/update_category_status', { id: ids.herbs, is_active: 'false' })).status, 200);
  assert.equal((await Category.findById(ids.herbs).lean()).is_active, false);

  const list = await owner.agent.get('/category_list?q=geedo&status=0');
  assert.equal(list.status, 200);
  assert.match(list.text, /Fresh Herbs/);
  assert.doesNotMatch(list.text, />Fruits</);
});

test('unit creation, duplicate codes and COUNT/WEIGHT rules', async () => {
  const owner = await sign_in(owner_email);
  const bunch = await post_json(owner, '/save_unit_details', { name_en: 'Bunch', name_so: 'Xidhmo', code: 'bunch', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: '1', allow_decimal: false });
  assert.equal(bunch.status, 201);
  ids.bunch = bunch.body.data.id;
  assert.equal((await Unit.findById(ids.bunch).lean()).code, 'BUNCH');

  const duplicate = await post_json(owner, '/save_unit_details', { name_en: 'Bunch 2', name_so: 'X', code: 'Bunch', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: '1' });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.code);

  const decimal_count = await post_json(owner, '/save_unit_details', { name_en: 'Box', name_so: 'Sanduuq', code: 'BOX', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: '1', allow_decimal: true });
  assert.equal(decimal_count.status, 400);
  assert.ok(decimal_count.body.error.fields.allow_decimal);
  const wrong_base = await post_json(owner, '/save_unit_details', { name_en: 'Gram', name_so: 'Garaam', code: 'G', unit_type: 'WEIGHT', base_unit: 'piece', conversion_factor: '1' });
  assert.ok(wrong_base.body.error.fields.base_unit);
  const fractional_factor = await post_json(owner, '/save_unit_details', { name_en: 'Gram', name_so: 'Garaam', code: 'G', unit_type: 'WEIGHT', base_unit: 'gram', conversion_factor: '0.5' });
  assert.ok(fractional_factor.body.error.fields.conversion_factor);
  const gram = await post_json(owner, '/save_unit_details', { name_en: 'Gram', name_so: 'Garaam', code: 'G', unit_type: 'WEIGHT', base_unit: 'gram', conversion_factor: '1', allow_decimal: true });
  assert.equal(gram.status, 201);
});

test('warehouse creation and duplicate codes', async () => {
  const owner = await sign_in(owner_email);
  const main = await post_json(owner, '/save_warehouse_details', { name: 'Mogadishu Main', code: 'mgq-01', city_id: ids.city, contact_phone: '+252 61 1234567' });
  assert.equal(main.status, 201);
  ids.main = main.body.data.id;
  assert.equal((await Warehouse.findById(ids.main).lean()).code, 'MGQ-01');

  const duplicate = await post_json(owner, '/save_warehouse_details', { name: 'Copy', code: 'MGQ-01', city_id: ids.city });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.code);
  const bad = await post_json(owner, '/save_warehouse_details', { name: '', code: 'x', contact_phone: 'call me' });
  assert.deepEqual(Object.keys(bad.body.error.fields).sort(), ['city_id', 'code', 'contact_phone', 'name']);

  const closed = await post_json(owner, '/save_warehouse_details', { name: 'Old Depot', code: 'OLD-01', city_id: ids.city, is_active: false });
  assert.equal(closed.status, 201);
  ids.closed = closed.body.data.id;
  assert.equal((await owner.agent.get('/warehouse_list?q=mogadishu')).status, 200);
});

test('storage zones validate the warehouse reference and inactive warehouses', async () => {
  const owner = await sign_in(owner_email);
  const unknown = await post_json(owner, '/save_storage_zone_details', { warehouse_id: new mongoose.Types.ObjectId().toString(), name: 'Cold', code: 'COLD-1', storage_type: 'REFRIGERATED' });
  assert.equal(unknown.status, 400);
  assert.ok(unknown.body.error.fields.warehouse_id);
  const inactive = await post_json(owner, '/save_storage_zone_details', { warehouse_id: ids.closed, name: 'Cold', code: 'COLD-1', storage_type: 'REFRIGERATED' });
  assert.equal(inactive.status, 400);
  assert.match(inactive.body.error.fields.warehouse_id, /inactive/);
  const bad_type = await post_json(owner, '/save_storage_zone_details', { warehouse_id: ids.main, name: 'Cold', code: 'COLD-1', storage_type: 'FREEZER' });
  assert.ok(bad_type.body.error.fields.storage_type);

  const cold = await post_json(owner, '/save_storage_zone_details', { warehouse_id: ids.main, name: 'Cold room', code: 'cold-1', storage_type: 'REFRIGERATED' });
  assert.equal(cold.status, 201);
  ids.cold = cold.body.data.id;
  const duplicate = await post_json(owner, '/save_storage_zone_details', { warehouse_id: ids.main, name: 'Cold 2', code: 'COLD-1', storage_type: 'AMBIENT' });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.code);
  const parked = await post_json(owner, '/save_storage_zone_details', { warehouse_id: ids.closed, name: 'Old cold', code: 'COLD-1', storage_type: 'AMBIENT', is_active: false });
  assert.equal(parked.status, 201, 'inactive zone may be recorded for an inactive warehouse; codes are unique per warehouse');
  const activate = await post_json(owner, '/update_storage_zone_status', { id: parked.body.data.id, is_active: 'true' });
  assert.equal(activate.status, 409);

  const add_page = await owner.agent.get('/add_storage_zone');
  assert.match(add_page.text, /Mogadishu Main/);
  assert.doesNotMatch(add_page.text, /Old Depot/, 'inactive warehouse not selectable');
  const list = await owner.agent.get(`/storage_zone_list?warehouse_id=${ids.main}&status=1`);
  assert.match(list.text, /COLD-1/);
  assert.doesNotMatch(list.text, /Old cold/);
});

test('products: count and weight quantities, references, SKU, no stock', async () => {
  const owner = await sign_in(owner_email);
  const mango = await post_json(owner, '/save_product_details', {
    name_en: 'Mango', name_so: 'Cambe', sku: 'frt-mango', category_id: ids.fruits, selling_unit_id: ids.pcs,
    minimum_qty_base: '1', increment_qty_base: '1', allow_one_time_order: true, allow_recurring_order: true, allow_business_order: false,
  });
  assert.equal(mango.status, 201);
  ids.mango = mango.body.data.id;
  const potato = await post_json(owner, '/save_product_details', {
    name_en: 'Potato', name_so: 'Baradho', sku: 'VEG-POTATO', category_id: ids.vegetables, selling_unit_id: ids.kg,
    minimum_qty_base: '500', increment_qty_base: '500', low_stock_threshold_base: '20000',
  });
  assert.equal(potato.status, 201);
  ids.potato = potato.body.data.id;
  const stored = await Product.findById(ids.potato).lean();
  assert.equal(stored.minimum_qty_base, 500);
  assert.ok(Number.isInteger(stored.increment_qty_base));

  const base = { name_en: 'Lime', name_so: 'Liin', sku: 'FRT-LIME', category_id: ids.fruits, selling_unit_id: ids.pcs };
  const fractional = await post_json(owner, '/save_product_details', { ...base, minimum_qty_base: '1.5', increment_qty_base: '1' });
  assert.equal(fractional.status, 400);
  assert.ok(fractional.body.error.fields.minimum_qty_base, 'fractional pieces rejected');
  const bad_step = await post_json(owner, '/save_product_details', { ...base, selling_unit_id: ids.kg, minimum_qty_base: '500', increment_qty_base: '300' });
  assert.ok(bad_step.body.error.fields.minimum_qty_base, 'minimum must sit on the increment grid');
  const zero = await post_json(owner, '/save_product_details', { ...base, minimum_qty_base: '0', increment_qty_base: '0' });
  assert.ok(zero.body.error.fields.minimum_qty_base && zero.body.error.fields.increment_qty_base);
  const inactive_category = await post_json(owner, '/save_product_details', { ...base, category_id: ids.herbs, minimum_qty_base: '1', increment_qty_base: '1' });
  assert.ok(inactive_category.body.error.fields.category_id);
  const unknown_unit = await post_json(owner, '/save_product_details', { ...base, selling_unit_id: new mongoose.Types.ObjectId().toString(), minimum_qty_base: '1', increment_qty_base: '1' });
  assert.ok(unknown_unit.body.error.fields.selling_unit_id);
  const duplicate_sku = await post_json(owner, '/save_product_details', { ...base, sku: 'Frt-Mango', minimum_qty_base: '1', increment_qty_base: '1' });
  assert.ok(duplicate_sku.body.error.fields.sku);

  const update = await post_json(owner, '/update_product_details', {
    id: ids.potato, name_en: 'Potato', name_so: 'Baradho', sku: 'VEG-POTATO', category_id: ids.vegetables, selling_unit_id: ids.kg,
    minimum_qty_base: '1000', increment_qty_base: '500', low_stock_threshold_base: '20000',
  });
  assert.equal(update.status, 200);
  assert.equal((await Product.findById(ids.potato).lean()).minimum_qty_base, 1000);

  const list = await owner.agent.get('/product_list');
  assert.match(list.text, /FRT-MANGO/);
  assert.match(list.text, /1 PCS/);
  assert.match(list.text, /1 KG/);
  const filtered = await owner.agent.get(`/product_list?category_id=${ids.vegetables}&selling_unit_id=${ids.kg}&status=1&q=potato`);
  assert.match(filtered.text, /VEG-POTATO/);
  assert.doesNotMatch(filtered.text, /FRT-MANGO/);
  const by_sku = await owner.agent.get('/product_list?search_by=sku&q=mango');
  assert.match(by_sku.text, /FRT-MANGO/);
  const by_somali = await owner.agent.get('/product_list?search_by=name_so&q=mango');
  assert.doesNotMatch(by_somali.text, /FRT-MANGO/, 'search type limits the searched field');
  assert.match(list.text, /Not Set/, 'unpriced products show Not Set');
  const details = await owner.agent.get(`/product_details?id=${ids.potato}`);
  assert.equal(details.status, 200);
  assert.match(details.text, /0.5 KG/);
  assert.match(details.text, /20 KG/);

  const collections = (await mongoose.connection.db.listCollections().toArray()).map((collection) => collection.name);
  assert.ok(!collections.some((name) => name.startsWith('inventory')), 'registering products creates no stock records');
});

test('a unit used by products cannot change its type, base unit or conversion factor', async () => {
  const owner = await sign_in(owner_email);
  const change = await post_json(owner, '/update_unit_details', { id: ids.kg, name_en: 'Kilogram', name_so: 'Kiilo', code: 'KG', unit_type: 'WEIGHT', base_unit: 'gram', conversion_factor: '500', allow_decimal: true });
  assert.equal(change.status, 400);
  assert.ok(change.body.error.fields.conversion_factor);
  const rename = await post_json(owner, '/update_unit_details', { id: ids.kg, name_en: 'Kilogramme', name_so: 'Kiilo', code: 'KG', unit_type: 'WEIGHT', base_unit: 'gram', conversion_factor: '1000', allow_decimal: true });
  assert.equal(rename.status, 200);
  const unused = await post_json(owner, '/update_unit_details', { id: ids.bunch, name_en: 'Bunch', name_so: 'Xidhmo', code: 'BUNCH', unit_type: 'COUNT', base_unit: 'piece', conversion_factor: '2' });
  assert.equal(unused.status, 200, 'unused unit can change');

  const deactivate_category = await post_json(owner, '/update_category_status', { id: ids.fruits, is_active: 'false' });
  assert.equal(deactivate_category.status, 200);
  const deactivate_mango = await post_json(owner, '/update_product_status', { id: ids.mango, is_active: 'false' });
  assert.equal(deactivate_mango.status, 200);
  assert.equal((await post_json(owner, '/update_product_status', { id: ids.mango, is_active: 'true' })).status, 409, 'cannot activate under an inactive category');
  await post_json(owner, '/update_category_status', { id: ids.fruits, is_active: 'true' });
  assert.equal((await post_json(owner, '/update_product_status', { id: ids.mango, is_active: 'true' })).status, 200);
});

test('Sub Admin: only granted pages and AJAX actions; hidden grants enable add pages', async () => {
  const clerk = await sign_in(clerk_email);
  const dashboard = await clerk.agent.get('/dashboard');
  assert.match(dashboard.text, /href="\/category_list"/);
  assert.doesNotMatch(dashboard.text, /href="\/unit_list"/);
  assert.doesNotMatch(dashboard.text, /href="\/warehouse_list"/);
  assert.doesNotMatch(dashboard.text, /href="\/product_list"/);

  assert.equal((await clerk.agent.get('/category_list')).status, 200);
  for (const url of ['/add_category', '/unit_list', '/add_unit', '/warehouse_list', '/storage_zone_list', '/product_list', '/add_product', '/product_details']) {
    assert.equal((await clerk.agent.get(url)).status, 403, url);
  }
  for (const url of ['/save_category_details', '/update_category_status', '/save_unit_details', '/save_warehouse_details', '/save_storage_zone_details', '/save_product_details', '/update_product_status']) {
    const res = await post_json(clerk, url, { id: ids.mango, is_active: 'false' });
    assert.equal(res.status, 403, url);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
  assert.equal((await Product.findById(ids.mango).lean()).is_active, true);

  await Admin.updateOne({ email_normalized: clerk_email }, { $push: { additional_url_array: ids['/add_category'] } });
  assert.equal((await clerk.agent.get('/add_category')).status, 200);
  const created = await post_json(clerk, '/save_category_details', { name_en: 'Spices', name_so: 'Xawaash' });
  assert.equal(created.status, 201);
  assert.equal((await post_json(clerk, '/update_category_details', { id: created.body.data.id, name_en: 'Spice', name_so: 'Xawaash' })).status, 403, 'edit needs /edit_category');
  const again = await clerk.agent.get('/category_list');
  assert.doesNotMatch(again.text, /class="nav-link[^"]*" href="\/add_category"/, 'hidden menu never in the sidebar');
});

test('CSRF is required on every new state-changing endpoint', async () => {
  const owner = await sign_in(owner_email);
  for (const url of ['/save_category_details', '/save_unit_details', '/save_warehouse_details', '/save_storage_zone_details', '/save_product_details', '/update_product_status', '/edit_product']) {
    const res = await owner.agent.post(url).set('X-Requested-With', 'XMLHttpRequest').send({ name_en: 'No token' });
    assert.equal(res.status, 403, url);
  }
  assert.equal(await Category.countDocuments({ name_en: 'No token' }), 0);
});

test('type 0 sidebar shows the database menus with the active parent expanded', async () => {
  const owner = await sign_in(owner_email);
  const res = await owner.agent.get('/unit_list');
  for (const url of ['/category_list', '/unit_list', '/product_list', '/warehouse_list', '/storage_zone_list', '/admin_lists']) {
    assert.match(res.text, new RegExp(`href="${url}"`), url);
  }
  assert.match(res.text, /class="nav-link origin-nav-child active" href="\/unit_list"/);
  assert.match(res.text, /aria-expanded="true"[^>]*>[^]*?<span>Products<\/span>/);
  assert.doesNotMatch(res.text, /class="nav-link[^"]*" href="\/add_unit"/);
  const edit = await owner.agent.post('/edit_product').type('form').send({ _csrf: owner.csrf, id: ids.mango });
  assert.match(edit.text, /class="nav-link origin-nav-child active" href="\/product_list"/, 'edit page highlights its list');

  await Menu.updateOne({ url: '/warehouse_list' }, { $set: { status: 0 } });
  const after_disable = await owner.agent.get('/dashboard');
  assert.doesNotMatch(after_disable.text, /href="\/warehouse_list"/, 'inactive menu leaves the sidebar');
  await Menu.updateOne({ url: '/warehouse_list' }, { $set: { status: 1 } });
});

test('activity log records master data and product changes without secrets', async () => {
  const actions = new Set((await ActivityLog.find({}).select('action').lean()).map((log) => log.action));
  for (const action of [
    'category_created', 'category_updated', 'category_status_changed', 'unit_created', 'unit_updated', 'warehouse_created',
    'storage_zone_created', 'product_created', 'product_updated', 'product_status_changed',
  ]) assert.ok(actions.has(action), action);
  const product_log = await ActivityLog.findOne({ action: 'product_updated' }).lean();
  assert.equal(product_log.target_type, 'product');
  assert.equal(product_log.before.minimum_qty_base, 500);
  assert.equal(product_log.after.minimum_qty_base, 1000);
  assert.ok(product_log.request_id);
  assert.doesNotMatch(JSON.stringify(await ActivityLog.find({}).lean()), /"password"|csrf/i);

  const owner = await sign_in(owner_email);
  const page = await owner.agent.get('/activity_logs?target_type=storage_zone');
  assert.equal(page.status, 200);
  assert.match(page.text, /storage_zone_created/);
  assert.doesNotMatch(page.text, /product_created/);
});
