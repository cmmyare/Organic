// Day 03: menu management, admin management, Sub Admin permissions, sidebar, activity logs.
// Same test database rules as admin_auth.test.js (organic_test, in-memory session store). Tests in this
// file run in order and build on each other's data (menus and admins created by earlier tests).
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
import { create_admin_app } from '../../admin/create_admin_app.js';
import { seed_menus } from '../../scripts/seed/seed_menus.js';

const logger = create_logger({ name: 'test', level: 'silent' });
const password = 'correct-horse-battery-staple';
const general_email = 'owner@origin.test';
const sub_email = 'clerk@origin.test';

const test_uri = process.env.TEST_MONGO_URI || (() => {
  const url = new URL(get_config().MONGO_URI);
  url.pathname = '/organic_test';
  return url.toString();
})();

const session_store = new session.MemoryStore();
const app = create_admin_app({ logger, session_store, session_secret: 'x'.repeat(40) });
const ids = {};

function csrf_from(html) {
  return html.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
}

async function sign_in(email, login_password = password) {
  const agent = request.agent(app);
  const page = await agent.get('/login');
  await agent.post('/login').type('form').send({ _csrf: csrf_from(page.text), email, password: login_password });
  const dashboard = await agent.get('/dashboard');
  assert.equal(dashboard.status, 200, `sign in as ${email}`);
  return { agent, csrf: csrf_from(dashboard.text) };
}

function post_json(signed_in, url, body) {
  if (['/save_admin_details', '/update_admin_details'].includes(url)) {
    body = { ...geography, can_view_all_regions: Number(body.type) === 0, ...body };
  }
  return signed_in.agent.post(url).set('X-Requested-With', 'XMLHttpRequest').set('X-CSRF-Token', signed_in.csrf).send(body);
}

let geography;

before(async () => {
  assert.match(new URL(test_uri).pathname, /_test$/, 'tests must run against a *_test database');
  await mongoose.connect(test_uri, { serverSelectionTimeoutMS: 15_000, autoIndex: false });
  geography = await test_geography();
  await Promise.all([Admin.deleteMany({}), Menu.deleteMany({}), ActivityLog.deleteMany({})]);
  await Promise.all([Admin.syncIndexes(), Menu.syncIndexes(), ActivityLog.syncIndexes()]);
  const admin = await Admin.create({ name: 'Owner', email_normalized: general_email, password: createHash('md5').update(password).digest('hex'), type: 0, can_view_all_regions: true });
  ids.owner = String(admin._id);
});

after(async () => {
  await Promise.all([Admin.deleteMany({}), Menu.deleteMany({}), ActivityLog.deleteMany({})]);
  await mongoose.disconnect();
});

test('menu initialization is idempotent and creates only menus for implemented pages', async () => {
  const first = await seed_menus();
  assert.equal(first.created, 103);
  const second = await seed_menus();
  assert.equal(second.created, 0, 'second run creates nothing');
  assert.equal(await Menu.countDocuments(), 103);
  assert.equal(await Menu.countDocuments({ is_hidden: true }), 67, 'add/edit/detail pages are hidden additional menus');
  const visible = (await Menu.find({ is_hidden: false }).select('title').lean()).map((menu) => menu.title).sort();
  assert.deepEqual(visible, ['Activity Logs', 'Admin List', 'Administration', 'Categories', 'Cities', 'Countries', 'Customer List', 'Customer Orders', 'Customers', 'Dashboard', 'Delivery', 'Delivery Routes', 'Districts', 'Expiry Monitoring', 'Inventory', 'Inventory Batches', 'Menu List', 'Orders', 'Procurement', 'Product List', 'Product Prices', 'Products', 'Purchase Orders', 'Quality Hold', 'Regions', 'Settings', 'Stock Adjustments', 'Stock Movements', 'Stock Overview', 'Stock Receipts', 'Storage Transfers', 'Storage Zones', 'Suppliers', 'Units', 'Warehouses', 'Wastage']);
  for (const menu of await Menu.find({ url: { $ne: null } }).select('url').lean()) ids[menu.url] = String(menu._id);
  ids.administration = String((await Menu.findOne({ title: 'Administration' }).lean())._id);
});

test('management pages require a session', async () => {
  for (const url of ['/admin_lists', '/add_admin', '/menu_list', '/add_menu', '/activity_logs']) {
    const res = await request(app).get(url);
    assert.equal(res.status, 302, url);
    assert.equal(res.headers.location, '/login');
  }
});

test('type 0 opens every management page; sidebar comes from the database and hides additional menus', async () => {
  const owner = await sign_in(general_email);
  for (const url of ['/admin_lists', '/add_admin', '/menu_list', '/add_menu', '/activity_logs']) {
    assert.equal((await owner.agent.get(url)).status, 200, url);
  }
  const res = await owner.agent.get('/admin_lists');
  for (const url of ['/dashboard', '/admin_lists', '/menu_list', '/activity_logs']) assert.match(res.text, new RegExp(`href="${url}"`));
  assert.match(res.text, /class="nav-link origin-nav-child active" href="\/admin_lists"/, 'current page highlighted');
  assert.doesNotMatch(res.text, /class="nav-link[^"]*" href="\/add_admin"/, 'hidden menu not in sidebar');
  assert.doesNotMatch(res.text, /class="nav-link[^"]*" href="\/edit_menu"/);

  const add_page = await owner.agent.get('/add_admin');
  assert.match(add_page.text, /class="nav-link origin-nav-child active" href="\/admin_lists"/, 'add page highlights its list');
  assert.match(add_page.text, /value="0"[^>]*>Admin<\/option>/);
  assert.match(add_page.text, /Sub Admin<\/option>/);
  assert.match(add_page.text, /Edit Admin<\/label>\s*<span class="badge[^"]*">Additional/, 'picker lists additional pages');
});

test('menu creation and editing with validation', async () => {
  const owner = await sign_in(general_email);

  const parent = await post_json(owner, '/save_menu_details', { title: 'Reports', type: 'parent', sort_order: '5', status: '1' });
  assert.equal(parent.status, 201);
  ids.reports = parent.body.data.id;
  const child = await post_json(owner, '/save_menu_details', { title: 'Sales Report', type: 'child', parent_menu: ids.reports, url: '/sales_report', sort_order: '1', status: '1' });
  assert.equal(child.status, 201);
  ids['/sales_report'] = child.body.data.id;
  const hidden = await post_json(owner, '/save_menu_details', { title: 'Export Sales', type: 'child', parent_menu: ids.reports, url: '/sales_export', is_hidden: true, status: '1' });
  assert.equal(hidden.status, 201);
  ids['/sales_export'] = hidden.body.data.id;
  assert.equal((await Menu.findById(ids['/sales_export']).lean()).is_hidden, true);

  const no_parent = await post_json(owner, '/save_menu_details', { title: 'Orphan', type: 'child', url: '/orphan' });
  assert.equal(no_parent.status, 400);
  assert.ok(no_parent.body.error.fields.parent_menu);
  const duplicate = await post_json(owner, '/save_menu_details', { title: 'Copy', type: 'child', parent_menu: ids.reports, url: '/admin_lists' });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.url);
  const unsafe = await post_json(owner, '/save_menu_details', { title: 'Bad', type: 'child', parent_menu: ids.reports, url: 'javascript:alert(1)' });
  assert.equal(unsafe.status, 400);
  assert.ok(unsafe.body.error.fields.url);
  const child_parent = await post_json(owner, '/save_menu_details', { title: 'Deep', type: 'child', parent_menu: ids['/sales_report'], url: '/deep' });
  assert.equal(child_parent.status, 400, 'a child cannot be the parent of another menu');

  const edit_page = await owner.agent.post('/edit_menu').type('form').send({ _csrf: owner.csrf, id: ids['/sales_report'] });
  assert.equal(edit_page.status, 200);
  assert.match(edit_page.text, /value="Sales Report"/);

  const updated = await post_json(owner, '/update_menu_details', { id: ids['/sales_report'], title: 'Sales Summary', type: 'child', parent_menu: ids.reports, url: '/sales_report', sort_order: '2', status: '1' });
  assert.equal(updated.status, 200);
  const saved = await Menu.findById(ids['/sales_report']).lean();
  assert.equal(saved.title, 'Sales Summary');
  assert.equal(saved.sort_order, 2);

  const demote_parent = await post_json(owner, '/update_menu_details', { id: ids.reports, title: 'Reports', type: 'child', parent_menu: ids.administration, url: '/reports' });
  assert.equal(demote_parent.status, 400, 'a parent with children cannot become a child');

  const list = await owner.agent.get('/menu_list?q=sales&status=1&type=child');
  assert.equal(list.status, 200);
  assert.match(list.text, /Sales Summary/);
  assert.doesNotMatch(list.text, /<td>\/admin_lists<\/td>/, 'filtered out');
  assert.match(list.text, /2 records/);
});

test('admin creation and editing; permissions stored as menu ObjectIds split by visibility', async () => {
  const owner = await sign_in(general_email);

  const short = await post_json(owner, '/save_admin_details', { name: 'Clerk', email: sub_email, type: '1', password: 'short' });
  assert.equal(short.status, 400);
  assert.ok(short.body.error.fields.password);
  const unknown_menu = await post_json(owner, '/save_admin_details', { name: 'Clerk', email: sub_email, type: '1', password, menu_ids: [new mongoose.Types.ObjectId().toString()] });
  assert.equal(unknown_menu.status, 400);
  assert.ok(unknown_menu.body.error.fields.menu_ids);

  const created = await post_json(owner, '/save_admin_details', {
    name: 'Clerk', email: ' Clerk@Origin.test ', phone: '+252 61 1234567', type: '1', password,
    menu_ids: [ids['/sales_report'], ids['/sales_export'], ids['/activity_logs']],
  });
  assert.equal(created.status, 201);
  ids.clerk = created.body.data.id;

  const clerk = await Admin.findById(ids.clerk).select('+password').lean();
  assert.equal(clerk.email_normalized, sub_email);
  assert.equal(clerk.type, 1);
  assert.deepEqual(clerk.url_array.map(String).sort(), [ids['/sales_report'], ids['/activity_logs']].sort());
  assert.deepEqual(clerk.additional_url_array.map(String), [ids['/sales_export']]);
  assert.ok(clerk.url_array.every((id) => id instanceof mongoose.Types.ObjectId));
  assert.equal(clerk.password, createHash('md5').update(password).digest('hex'));

  const duplicate = await post_json(owner, '/save_admin_details', { name: 'Again', email: sub_email, type: '1', password });
  assert.equal(duplicate.status, 400);
  assert.ok(duplicate.body.error.fields.email);

  const edit_page = await owner.agent.post('/edit_admin').type('form').send({ _csrf: owner.csrf, id: ids.clerk });
  assert.equal(edit_page.status, 200);
  assert.match(edit_page.text, new RegExp(`value="${ids['/sales_report']}" id="menu_${ids['/sales_report']}" checked`), 'assigned menus pre-selected');
  assert.doesNotMatch(edit_page.text, new RegExp(`value="${ids['/menu_list']}" id="menu_${ids['/menu_list']}" checked`));

  const second_admin = await post_json(owner, '/save_admin_details', { name: 'Partner', email: 'partner@origin.test', type: '0', password, menu_ids: [ids['/sales_report']] });
  assert.equal(second_admin.status, 201);
  ids.partner = second_admin.body.data.id;
  const partner = await Admin.findById(ids.partner).lean();
  assert.equal(partner.url_array.length, 0, 'type 0 keeps no individual grants');

  const list = await owner.agent.get('/admin_lists?q=clerk&type=1&status=1');
  assert.match(list.text, /clerk@origin\.test/);
  assert.doesNotMatch(list.text, /partner@origin\.test/);
  assert.match(list.text, /3 menus/);
});

test('type 1 sidebar and access: only granted menus, their parents, and hidden granted pages', async () => {
  const clerk = await sign_in(sub_email);
  const res = await clerk.agent.get('/dashboard');
  assert.match(res.text, /href="\/sales_report"/);
  assert.match(res.text, /href="\/activity_logs"/);
  assert.match(res.text, /data-bs-toggle="collapse"[^>]*>\s*<svg[^]*?<span>Reports<\/span>/, 'parent of a granted child is shown');
  assert.match(res.text, /data-bs-toggle="collapse"[^>]*>\s*<svg[^]*?<span>Administration<\/span>/);
  assert.doesNotMatch(res.text, /href="\/admin_lists"/);
  assert.doesNotMatch(res.text, /href="\/menu_list"/);
  assert.doesNotMatch(res.text, /href="\/sales_export"/, 'hidden menu not in sidebar');
  assert.doesNotMatch(res.text, /class="nav-link[^"]*" href="\/dashboard"/, 'Dashboard menu not granted to this Sub Admin');

  assert.equal((await clerk.agent.get('/dashboard')).status, 200, 'dashboard always reachable');
  assert.equal((await clerk.agent.get('/activity_logs')).status, 200);
  assert.equal((await clerk.agent.get('/sales_report')).status, 404, 'granted: passes guard (no page yet)');
  assert.equal((await clerk.agent.get('/sales_export')).status, 404, 'hidden granted menu is accessible');
  assert.equal((await clerk.agent.get('/admin_lists')).status, 403);
  assert.equal((await clerk.agent.get('/menu_list')).status, 403);
  assert.equal((await clerk.agent.get('/some_unmapped_page')).status, 403, 'unmapped routes denied by default');

  const owner = await sign_in(general_email);
  assert.equal((await owner.agent.get('/some_unmapped_page')).status, 404);
});

test('session holds a refreshed snapshot of the resolved permissions', async () => {
  await sign_in(sub_email);
  const sessions = await new Promise((resolve, reject) => session_store.all((error, all) => (error ? reject(error) : resolve(Object.values(all)))));
  const snapshot = sessions.find((item) => item.admin_id === ids.clerk);
  assert.equal(snapshot.admin_type, 1);
  assert.deepEqual(snapshot.permissions.allowed_urls.sort(), ['/activity_logs', '/sales_export', '/sales_report']);
  assert.deepEqual(snapshot.permissions.additional_menu_ids, [ids['/sales_export']]);
  assert.ok(snapshot.permissions.menu_tree.some((parent) => parent.title === 'Reports'));
});

test('unauthorized page and AJAX requests return 403 for a Sub Admin', async () => {
  const clerk = await sign_in(sub_email);
  for (const url of ['/save_admin_details', '/update_admin_details', '/update_admin_status', '/reset_admin_password',
    '/save_menu_details', '/update_menu_details', '/update_menu_status', '/get_menu_by_ids', '/edit_admin', '/edit_menu']) {
    const res = await post_json(clerk, url, { id: ids.clerk });
    assert.equal(res.status, 403, url);
    assert.equal(res.body.error.code, 'FORBIDDEN', url);
  }
  const page = await clerk.agent.get('/add_menu');
  assert.equal(page.status, 403);
  assert.match(page.text, /403/);
});

test('privilege escalation is blocked even when management menus are granted', async () => {
  await Admin.updateOne({ _id: ids.clerk }, { $push: { url_array: ids['/admin_lists'], additional_url_array: { $each: [ids['/add_admin'], ids['/edit_admin']] } } });
  const clerk = await sign_in(sub_email);
  assert.equal((await clerk.agent.get('/admin_lists')).status, 403, 'admin management is type 0 only');

  const self_promote = await post_json(clerk, '/update_admin_details', { id: ids.clerk, name: 'Clerk', email: sub_email, type: '0' });
  assert.equal(self_promote.status, 403);
  const new_admin = await post_json(clerk, '/save_admin_details', { name: 'Evil', email: 'evil@origin.test', type: '0', password });
  assert.equal(new_admin.status, 403);
  assert.equal((await Admin.findById(ids.clerk).lean()).type, 1);
  assert.equal(await Admin.countDocuments({ email_normalized: 'evil@origin.test' }), 0);

  await Admin.updateOne({ _id: ids.clerk }, { $pull: { url_array: ids['/admin_lists'], additional_url_array: { $in: [ids['/add_admin'], ids['/edit_admin']] } } });
});

test('permission changes apply on the Sub Admin\'s next request without signing in again', async () => {
  const clerk = await sign_in(sub_email);
  const owner = await sign_in(general_email);
  assert.equal((await clerk.agent.get('/activity_logs')).status, 200);

  const removed = await post_json(owner, '/update_admin_details', { id: ids.clerk, name: 'Clerk', email: sub_email, phone: '', type: '1', menu_ids: [ids['/sales_report']] });
  assert.equal(removed.status, 200);
  assert.equal((await clerk.agent.get('/activity_logs')).status, 403);
  assert.doesNotMatch((await clerk.agent.get('/dashboard')).text, /href="\/activity_logs"/);

  const restored = await post_json(owner, '/update_admin_details', { id: ids.clerk, name: 'Clerk', email: sub_email, type: '1', menu_ids: [ids['/sales_report'], ids['/sales_export'], ids['/activity_logs']] });
  assert.equal(restored.status, 200);
  assert.equal((await clerk.agent.get('/activity_logs')).status, 200);
});

test('inactive menus are hidden and blocked; an inactive parent blocks its children', async () => {
  const clerk = await sign_in(sub_email);
  const owner = await sign_in(general_email);

  assert.equal((await post_json(owner, '/update_menu_status', { id: ids['/sales_report'], status: '0' })).status, 200);
  assert.doesNotMatch((await clerk.agent.get('/dashboard')).text, /href="\/sales_report"/);
  assert.equal((await clerk.agent.get('/sales_report')).status, 403);
  assert.equal((await post_json(owner, '/update_menu_status', { id: ids['/sales_report'], status: '1' })).status, 200);
  assert.equal((await clerk.agent.get('/sales_report')).status, 404);

  assert.equal((await post_json(owner, '/update_menu_status', { id: ids.reports, status: '0' })).status, 200);
  const sidebar = (await clerk.agent.get('/dashboard')).text;
  assert.doesNotMatch(sidebar, /href="\/sales_report"/);
  assert.doesNotMatch(sidebar, /origin-nav-group">Reports</);
  assert.equal((await clerk.agent.get('/sales_report')).status, 403, 'child of inactive parent');
  assert.equal((await clerk.agent.get('/sales_export')).status, 403, 'hidden child of inactive parent');
  assert.doesNotMatch((await owner.agent.get('/dashboard')).text, /href="\/sales_report"/, 'type 0 sidebar too');
  assert.equal((await post_json(owner, '/update_menu_status', { id: ids.reports, status: '1' })).status, 200);
});

test('last active Admin cannot be deactivated or demoted; self-protection', async () => {
  const owner = await sign_in(general_email);
  assert.equal((await post_json(owner, '/update_admin_status', { id: ids.partner, is_active: 'false' })).status, 200);

  const self_off = await post_json(owner, '/update_admin_status', { id: ids.owner, is_active: 'false' });
  assert.equal(self_off.status, 409);
  assert.equal(self_off.body.error.code, 'LAST_ADMIN');
  const self_demote = await post_json(owner, '/update_admin_details', { id: ids.owner, name: 'Owner', email: general_email, type: '1' });
  assert.equal(self_demote.status, 409);
  assert.equal(self_demote.body.error.code, 'LAST_ADMIN');
  assert.equal((await Admin.findById(ids.owner).lean()).type, 0);
  assert.equal((await Admin.findById(ids.owner).lean()).is_active, true);

  assert.equal((await post_json(owner, '/update_admin_status', { id: ids.partner, is_active: 'true' })).status, 200);
  const self_off_again = await post_json(owner, '/update_admin_status', { id: ids.owner, is_active: 'false' });
  assert.equal(self_off_again.status, 400, 'with another Admin active, you still cannot deactivate yourself');
  assert.equal(self_off_again.body.error.code, 'SELF_DEACTIVATE');
});

test('deactivating an admin revokes their session; password reset revokes sessions and changes the password', async () => {
  const owner = await sign_in(general_email);
  let clerk = await sign_in(sub_email);

  assert.equal((await post_json(owner, '/update_admin_status', { id: ids.clerk, is_active: 'false' })).status, 200);
  assert.equal((await clerk.agent.get('/dashboard')).headers.location, '/login');
  assert.equal((await post_json(owner, '/update_admin_status', { id: ids.clerk, is_active: 'true' })).status, 200);

  clerk = await sign_in(sub_email);
  const new_password = 'another-long-password-42';
  assert.equal((await post_json(owner, '/reset_admin_password', { id: ids.clerk, password: 'short' })).status, 400);
  assert.equal((await post_json(owner, '/reset_admin_password', { id: ids.clerk, password: new_password })).status, 200);
  assert.equal((await clerk.agent.get('/dashboard')).headers.location, '/login', 'existing session revoked');
  const fresh = request.agent(app);
  const login_page = await fresh.get('/login');
  const old_login = await fresh.post('/login').type('form').send({ _csrf: csrf_from(login_page.text), email: sub_email, password });
  assert.equal(old_login.status, 401, 'old password rejected');
  await sign_in(sub_email, new_password);

  assert.equal((await post_json(owner, '/reset_admin_password', { id: ids.owner, password: new_password })).status, 200);
  assert.equal((await owner.agent.get('/dashboard')).status, 200, 'own reset keeps the current session');
});

test('activity log records admin and menu changes with before/after and never secrets', async () => {
  const logs = await ActivityLog.find({}).lean();
  const actions = new Set(logs.map((log) => log.action));
  for (const action of ['menu_created', 'menu_updated', 'menu_status_changed', 'admin_created', 'admin_permissions_updated', 'admin_status_changed', 'admin_password_reset']) {
    assert.ok(actions.has(action), action);
  }
  const permission_change = logs.find((log) => log.action === 'admin_permissions_updated');
  assert.equal(String(permission_change.admin_id), ids.owner);
  assert.equal(permission_change.admin_name, 'Owner');
  assert.equal(String(permission_change.target_id), ids.clerk);
  assert.ok(permission_change.before.url_array.length !== permission_change.after.url_array.length);
  assert.ok(permission_change.request_id);
  assert.ok(permission_change.created_at instanceof Date);

  const menu_update = logs.find((log) => log.action === 'menu_updated' && String(log.target_id) === ids['/sales_report']);
  assert.equal(menu_update.before.title, 'Sales Report');
  assert.equal(menu_update.after.title, 'Sales Summary');

  const everything = JSON.stringify(logs);
  assert.doesNotMatch(everything, /"password(_hash)?"/, 'no password fields');
  assert.ok(!everything.includes('another-long-password-42'));
  assert.ok(!everything.includes(createHash('md5').update(password).digest('hex')), 'no password hashes');
  assert.ok(!everything.includes(createHash('md5').update('another-long-password-42').digest('hex')));

  const owner = await sign_in(general_email, 'another-long-password-42');
  const page = await owner.agent.get('/activity_logs?target_type=menu');
  assert.equal(page.status, 200);
  assert.match(page.text, /menu_status_changed/);
  assert.doesNotMatch(page.text, /admin_created/);
});

test('get_menu_by_ids returns the titles of assigned menus', async () => {
  const owner = await sign_in(general_email, 'another-long-password-42');
  const res = await post_json(owner, '/get_menu_by_ids', { ids: [ids['/activity_logs'], ids['/sales_export'], 'not-an-id'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.menus.map((menu) => menu.title).sort(), ['Activity Logs', 'Export Sales']);
});
