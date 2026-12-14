// Day 05/06: product pricing, price history, effective periods, concurrency, permissions and the standard filter layout.
// Runs against the organic_test database with an in-memory session store. Tests run in order and share data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { test_geography } from './geography_fixture.js';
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
import { ProductPrice } from '../../shared/models/product_price.js';
import { get_current_prices } from '../../shared/services/pricing.js';
import { utc_to_business_input } from '../../shared/utils/business_time.js';
import { create_admin_app } from '../../admin/create_admin_app.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';
import { seed_master_data } from '../../scripts/seed/seed_master_data.js';

const logger = create_logger({ name: 'test', level: 'silent' });
const password = 'correct-horse-battery-staple';
const models = [Admin, Menu, ActivityLog, City, Category, Unit, Warehouse, StorageZone, Product, ProductPrice];
const emails = {
  owner: 'price-owner@origin.test',
  viewer: 'product-viewer@origin.test',
  price_viewer: 'price-viewer@origin.test',
  pricer: 'pricer@origin.test',
};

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
  if (url === '/save_product_price') body = { city_id: ids.city, ...body };
  return signed_in.agent.post(url).set('X-Requested-With', 'XMLHttpRequest').set('X-CSRF-Token', signed_in.csrf).send(body);
}

async function timeline(product_id, price_type) {
  return ProductPrice.find({ product_id, price_type }).sort({ effective_from: 1 }).lean();
}

function assert_contiguous(rows, label) {
  for (let index = 0; index < rows.length - 1; index += 1) {
    assert.equal(rows[index].effective_to?.getTime(), rows[index + 1].effective_from.getTime(), `${label}: period ${index} ends where the next starts`);
  }
  assert.equal(rows.filter((row) => row.effective_to === null).length, 1, `${label}: exactly one open-ended price`);
}

before(async () => {
  assert.match(new URL(test_uri).pathname, /_test$/, 'tests must run against a *_test database');
  await mongoose.connect(test_uri, { serverSelectionTimeoutMS: 15_000, autoIndex: false });
  const geography = await test_geography();
  await Promise.all(models.map((model) => model.deleteMany({})));
  await Promise.all(models.map((model) => model.syncIndexes()));
  await seed_menus();
  await seed_master_data();
  await City.updateMany({}, { $set: geography });
  ids.city = String((await City.findOne({ code: 'MGQ' }).lean())._id);
  for (const menu of await Menu.find({ url: { $ne: null } }).select('url').lean()) ids[menu.url] = menu._id;
  const hashed = createHash('md5').update(password).digest('hex');
  await Admin.create([
    { name: 'Price Owner', email_normalized: emails.owner, password: hashed, type: 0, can_view_all_regions: true },
    { name: 'Product Viewer', email_normalized: emails.viewer, password: hashed, type: 1, ...geography, url_array: [ids['/product_list']] },
    { name: 'Price Viewer', email_normalized: emails.price_viewer, password: hashed, type: 1, ...geography, url_array: [ids['/product_price_list']], additional_url_array: [ids['/product_price_history']] },
    { name: 'Pricer', email_normalized: emails.pricer, password: hashed, type: 1, ...geography, url_array: [ids['/product_price_list']], additional_url_array: [ids['/update_product_price']] },
  ]);
  const fruits = await Category.findOne({ name_en: 'Fruits' }).lean();
  const vegetables = await Category.findOne({ name_en: 'Vegetables' }).lean();
  const pcs = await Unit.findOne({ code: 'PCS' }).lean();
  const kg = await Unit.findOne({ code: 'KG' }).lean();
  ids.kg = String(kg._id);
  ids.pcs = String(pcs._id);
  const [mango, potato, onion] = await Product.create([
    { name_en: 'Mango', name_so: 'Cambe', sku: 'PRD-001', category_id: fruits._id, selling_unit_id: pcs._id, minimum_qty_base: 1, increment_qty_base: 1 },
    { name_en: 'Potato', name_so: 'Baradho', sku: 'PRD-002', category_id: vegetables._id, selling_unit_id: kg._id, minimum_qty_base: 500, increment_qty_base: 500 },
    { name_en: 'Onion', name_so: 'Basal', sku: 'PRD-003', category_id: vegetables._id, selling_unit_id: kg._id, minimum_qty_base: 500, increment_qty_base: 500 },
  ]);
  ids.mango = String(mango._id);
  ids.potato = String(potato._id);
  ids.onion = String(onion._id);
});

after(async () => {
  await Promise.all(models.map((model) => model.deleteMany({})));
  await mongoose.disconnect();
});

test('pricing menus: Product Prices visible, Update Price and Price History hidden', async () => {
  const menus = await Menu.find({ url: { $in: ['/product_price_list', '/update_product_price', '/product_price_history'] } }).lean();
  assert.equal(menus.length, 3);
  assert.equal(menus.find((menu) => menu.url === '/product_price_list').is_hidden, false);
  assert.ok(menus.filter((menu) => menu.url !== '/product_price_list').every((menu) => menu.is_hidden));
  const owner = await sign_in(emails.owner);
  const dashboard = await owner.agent.get('/dashboard');
  assert.match(dashboard.text, /href="\/product_price_list"/);
  assert.doesNotMatch(dashboard.text, /href="\/update_product_price"/);
});

test('a retail price can be set without a wholesale price, stored in integer cents', async () => {
  const owner = await sign_in(emails.owner);
  const form = await owner.agent.post('/update_product_price').type('form').send({ _csrf: owner.csrf, id: ids.mango });
  assert.equal(form.status, 200);
  assert.match(form.text, /New retail price \(\$ \/ PCS\)/);
  assert.match(form.text, /Not Set/);

  const saved = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.45', change_reason: 'Opening price' });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const rows = await timeline(ids.mango, 'RETAIL');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_cents, 45);
  assert.equal(rows[0].currency, 'USD');
  assert.equal(rows[0].previous_amount_cents, null);
  assert.equal(rows[0].effective_to, null);
  assert.equal(await ProductPrice.countDocuments({ product_id: ids.mango, price_type: 'WHOLESALE' }), 0, 'wholesale untouched');

  const potato = await post_json(owner, '/save_product_price', { product_id: ids.potato, retail_price: '1', wholesale_price: '0.80', change_reason: 'Opening price' });
  assert.equal(potato.status, 201);
  const current = (await get_current_prices([ids.potato]))[ids.potato];
  assert.equal(current.RETAIL.amount_cents, 100);
  assert.equal(current.WHOLESALE.amount_cents, 80);
});

test('a wholesale price can be added later on its own', async () => {
  const owner = await sign_in(emails.owner);
  const saved = await post_json(owner, '/save_product_price', { product_id: ids.mango, wholesale_price: '0.35', change_reason: 'Business price list' });
  assert.equal(saved.status, 201);
  const current = (await get_current_prices([ids.mango]))[ids.mango];
  assert.equal(current.RETAIL.amount_cents, 45);
  assert.equal(current.WHOLESALE.amount_cents, 35);
});

test('invalid money, past dates and missing reasons are rejected', async () => {
  const owner = await sign_in(emails.owner);
  for (const value of ['-1', '0', '0.00', '1.234', 'abc', '1e2', '0.5.0', '$1']) {
    const res = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: value, change_reason: 'Bad input' });
    assert.equal(res.status, 400, value);
    assert.ok(res.body.error.fields.retail_price, value);
  }
  const nothing = await post_json(owner, '/save_product_price', { product_id: ids.mango, change_reason: 'Nothing' });
  assert.equal(nothing.status, 400);
  const no_reason = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.50', change_reason: ' ' });
  assert.ok(no_reason.body.error.fields.change_reason);
  const past = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.50', change_reason: 'Backdated', effective_from: '2020-01-01T08:00' });
  assert.ok(past.body.error.fields.effective_from);
  const unknown = await post_json(owner, '/save_product_price', { product_id: new mongoose.Types.ObjectId().toString(), retail_price: '0.50', change_reason: 'Missing' });
  assert.equal(unknown.status, 404);
  const same = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.45', change_reason: 'Same again' });
  assert.equal(same.status, 409, 'a change to the same amount is refused');
  assert.equal(await ProductPrice.countDocuments({ product_id: ids.mango }), 2, 'nothing was written');
});

test('a price change keeps the previous price as history', async () => {
  const owner = await sign_in(emails.owner);
  const saved = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.50', change_reason: 'Supplier cost up' });
  assert.equal(saved.status, 201);
  const rows = await timeline(ids.mango, 'RETAIL');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].amount_cents, 45, 'old price still stored');
  assert.ok(rows[0].effective_to, 'old price closed');
  assert.equal(rows[1].amount_cents, 50);
  assert.equal(rows[1].previous_amount_cents, 45);
  assert_contiguous(rows, 'mango retail');
  assert.equal((await get_current_prices([ids.mango]))[ids.mango].RETAIL.amount_cents, 50);

  const history = await owner.agent.get(`/product_price_history?product_id=${ids.mango}&price_type=RETAIL`);
  assert.equal(history.status, 200);
  assert.match(history.text, /\$0\.45/);
  assert.match(history.text, /\$0\.50/);
  assert.match(history.text, /Supplier cost up/);
  assert.match(history.text, /Price Owner/);
  assert.doesNotMatch(history.text, /js_ajax_form|js_post_action/, 'history is read-only');
});

test('a scheduled future price does not change today\'s price', async () => {
  const owner = await sign_in(emails.owner);
  const future = new Date(Date.now() + 3 * 86_400_000);
  const future_local = utc_to_business_input(future, 'Africa/Mogadishu');
  const saved = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.55', change_reason: 'Season end', effective_from: future_local });
  assert.equal(saved.status, 201);
  assert.equal((await get_current_prices([ids.mango]))[ids.mango].RETAIL.amount_cents, 50, 'today still 50');
  assert.equal((await get_current_prices([ids.mango], new Date(future.getTime() + 60_000)))[ids.mango].RETAIL.amount_cents, 55, 'after the start 55');

  const duplicate_start = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.60', change_reason: 'Clash', effective_from: future_local });
  assert.equal(duplicate_start.status, 409, 'two prices may not start at the same time');

  const now_change = await post_json(owner, '/save_product_price', { product_id: ids.mango, retail_price: '0.52', change_reason: 'Correction before the scheduled change' });
  assert.equal(now_change.status, 201);
  const rows = await timeline(ids.mango, 'RETAIL');
  assert_contiguous(rows, 'mango retail after insert');
  const inserted = rows.find((row) => row.amount_cents === 52);
  assert.equal(inserted.effective_to.getTime(), rows.find((row) => row.amount_cents === 55).effective_from.getTime(), 'inserted price ends where the scheduled one starts');

  const list = await owner.agent.get('/product_price_list?price_status=scheduled');
  assert.match(list.text, /PRD-001/);
  assert.match(list.text, /Next \$0\.55/);
  assert.doesNotMatch(list.text, /PRD-002/);
});

test('concurrent price changes never create overlapping periods', async () => {
  const owner = await sign_in(emails.owner);
  const amounts = ['1.10', '1.20', '1.30', '1.40', '1.50', '1.60'];
  const results = await Promise.all(amounts.map((amount, index) => post_json(owner, '/save_product_price', {
    product_id: ids.onion, retail_price: amount, change_reason: `Concurrent ${index}`,
    effective_from: index % 2 ? utc_to_business_input(new Date(Date.now() + (index + 1) * 86_400_000), 'Africa/Mogadishu') : '',
  })));
  for (const res of results) assert.ok([201, 409].includes(res.status), `status ${res.status}: ${JSON.stringify(res.body)}`);
  assert.ok(results.filter((res) => res.status === 201).length >= 4, 'serialized changes succeed');
  const rows = await timeline(ids.onion, 'RETAIL');
  assert.equal(rows.length, results.filter((res) => res.status === 201).length);
  assert_contiguous(rows, 'onion retail');
  const now = new Date();
  const covering = rows.filter((row) => row.effective_from <= now && (!row.effective_to || row.effective_to > now));
  assert.equal(covering.length, 1, 'exactly one current price');
  assert.ok((await Product.findById(ids.onion).lean()).price_revision >= 4);
});

test('product list and price list show current prices and Not Set', async () => {
  const owner = await sign_in(emails.owner);
  const list = await owner.agent.get('/product_list');
  assert.match(list.text, /\$0\.52/, 'mango current retail');
  assert.match(list.text, /\$0\.35/, 'mango wholesale');
  assert.match(list.text, /\$1\.00/, 'potato retail per kg');
  assert.match(list.text, /Not Set/, 'onion has no wholesale price');
  for (const action of ['View Details', 'Edit', 'Update Price', 'Price History', 'Deactivate']) assert.match(list.text, new RegExp(action));

  const not_set = await owner.agent.get('/product_price_list?price_type=WHOLESALE&price_status=not_set');
  assert.match(not_set.text, /PRD-003/);
  assert.doesNotMatch(not_set.text, /PRD-001/);
  const set = await owner.agent.get('/product_price_list?price_status=set');
  assert.match(set.text, /PRD-001/);
  assert.match(set.text, /PRD-002/);
  assert.doesNotMatch(set.text, /PRD-003/);
});

test('the selling unit is locked once a product has prices', async () => {
  const owner = await sign_in(emails.owner);
  const product = await Product.findById(ids.mango).lean();
  const change = await post_json(owner, '/update_product_details', {
    id: ids.mango, name_en: 'Mango', name_so: 'Cambe', sku: 'PRD-001', category_id: String(product.category_id), selling_unit_id: ids.kg,
    minimum_qty_base: '1000', increment_qty_base: '1000',
  });
  assert.equal(change.status, 400);
  assert.ok(change.body.error.fields.selling_unit_id);
  const rename = await post_json(owner, '/update_product_details', {
    id: ids.mango, name_en: 'Mango', name_so: 'Cambe', sku: 'PRD-001', category_id: String(product.category_id), selling_unit_id: ids.pcs,
    minimum_qty_base: '1', increment_qty_base: '1',
  });
  assert.equal(rename.status, 200);
  const edit = await owner.agent.post('/edit_product').type('form').send({ _csrf: owner.csrf, id: ids.mango });
  assert.match(edit.text, /Locked: this product already has prices/);
});

test('viewing products does not grant price changes', async () => {
  const viewer = await sign_in(emails.viewer);
  const list = await viewer.agent.get('/product_list');
  assert.equal(list.status, 200);
  assert.doesNotMatch(list.text, /Update Price/);
  assert.doesNotMatch(list.text, /href="\/add_product"/);
  for (const url of ['/product_price_list', `/update_product_price?id=${ids.mango}`, `/product_price_history?product_id=${ids.mango}`]) {
    assert.equal((await viewer.agent.get(url)).status, 403, url);
  }
  const save = await post_json(viewer, '/save_product_price', { product_id: ids.mango, retail_price: '9.99', change_reason: 'Not allowed' });
  assert.equal(save.status, 403);

  const price_viewer = await sign_in(emails.price_viewer);
  const prices = await price_viewer.agent.get('/product_price_list');
  assert.equal(prices.status, 200);
  assert.doesNotMatch(prices.text, /Update Price/, 'no update link without the grant');
  assert.equal((await price_viewer.agent.get(`/product_price_history?product_id=${ids.mango}`)).status, 200);
  assert.equal((await price_viewer.agent.get(`/update_product_price?id=${ids.mango}`)).status, 403);
  const denied = await post_json(price_viewer, '/save_product_price', { product_id: ids.mango, retail_price: '9.99', change_reason: 'Not allowed' });
  assert.equal(denied.status, 403);
  assert.equal((await get_current_prices([ids.mango]))[ids.mango].RETAIL.amount_cents, 52, 'price unchanged');

  const pricer = await sign_in(emails.pricer);
  assert.equal((await pricer.agent.post('/update_product_price').type('form').send({ _csrf: pricer.csrf, id: ids.potato })).status, 200);
  const allowed = await post_json(pricer, '/save_product_price', { product_id: ids.potato, wholesale_price: '0.85', change_reason: 'Granted change' });
  assert.equal(allowed.status, 201);
  assert.equal((await pricer.agent.get('/product_list')).status, 403, 'price grant does not open product management');
});

test('price changes require a CSRF token', async () => {
  const owner = await sign_in(emails.owner);
  const res = await owner.agent.post('/save_product_price').set('X-Requested-With', 'XMLHttpRequest')
    .send({ product_id: ids.mango, retail_price: '0.99', change_reason: 'No token' });
  assert.equal(res.status, 403);
  assert.equal((await get_current_prices([ids.mango]))[ids.mango].RETAIL.amount_cents, 52);
});

test('price changes are in the activity log with old and new values and no secrets', async () => {
  const logs = await ActivityLog.find({ action: 'product_price_changed' }).sort({ created_at: 1 }).lean();
  assert.ok(logs.length >= 6);
  const change = logs.find((log) => log.after.change_reason === 'Supplier cost up');
  assert.equal(change.target_type, 'product_price');
  assert.equal(String(change.target_id), ids.mango);
  assert.equal(change.admin_name, 'Price Owner');
  assert.deepEqual(change.before, { RETAIL: 45 });
  assert.deepEqual(change.after.prices, { RETAIL: 50 });
  assert.ok(change.after.effective_from);
  assert.ok(change.request_id);
  const text = JSON.stringify(logs);
  assert.doesNotMatch(text, /password|csrf|session|correct-horse/i);
  const owner = await sign_in(emails.owner);
  const page = await owner.agent.get('/activity_logs?target_type=product_price');
  assert.match(page.text, /product_price_changed/);
});

test('every list page uses the standard filter layout with pagination and a compact Apply', async () => {
  const owner = await sign_in(emails.owner);
  const pages = ['/admin_lists', '/menu_list', '/activity_logs', '/category_list', '/unit_list', '/warehouse_list', '/storage_zone_list', '/product_list', '/product_price_list', '/product_price_history', '/city_list', '/supplier_list', '/purchase_order_list'];
  for (const url of pages) {
    const res = await owner.agent.get(`${url}?q=zz&search_by=`);
    assert.equal(res.status, 200, url);
    const form = res.text.match(/<form method="get"[^]*?<\/form>/)[0];
    assert.match(form, /class="origin-filter-footer"[^]*?class="pagination[^]*?<button type="submit" class="btn btn-origin btn-sm origin-apply">Apply<\/button>/, `${url}: pagination then Apply in the last row`);
    assert.doesNotMatch(form, /w-100/, `${url}: Apply is not full width`);
    assert.doesNotMatch(form, /name="page"/, `${url}: Apply resets to page 1`);
    assert.ok(res.text.indexOf('origin-filter-footer') < res.text.indexOf('origin-table-wrap'), `${url}: table below filters`);
  }
  for (const url of ['/activity_logs', '/product_price_list', '/product_price_history', '/purchase_order_list']) {
    const res = await owner.agent.get(url);
    const fields = [...res.text.match(/<form method="get"[^]*?<\/form>/)[0].matchAll(/<label class="form-label small mb-1" for="([a-z_]+)"/g)].map((match) => match[1]);
    assert.deepEqual(fields.slice(2, 4), ['from_date', 'to_date'], `${url}: date range closes the first row`);
  }
  const filtered = await owner.agent.get('/product_list?search_by=sku&q=PRD&status=1');
  assert.match(filtered.text, /href="\/product_list\?q=PRD&amp;search_by=sku&amp;status=1&amp;category_id=&amp;selling_unit_id=&amp;city_id=[a-f0-9]{24}&amp;page=1"/, 'pagination keeps the filters');
  const dated = await owner.agent.get('/activity_logs?from_date=2000-01-01&to_date=2000-01-02');
  assert.match(dated.text, /No activity|0 records/);
  const all_dates = await owner.agent.get(`/activity_logs?from_date=2000-01-01&to_date=${utc_to_business_input(new Date(), 'Africa/Mogadishu').slice(0, 10)}`);
  assert.match(all_dates.text, /product_price_changed/);
});
