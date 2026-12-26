import { randomBytes, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';
import { City } from '../../shared/models/city.js';
import { regional_context } from '../../shared/utils/regional_scope.js';

const unsafe_methods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const always_allowed_paths = new Set(['/', '/dashboard', '/logout']);

export const global_only_paths = new Set([
  '/menu_list', '/add_menu', '/edit_menu', '/save_menu_details', '/update_menu_details', '/update_menu_status', '/get_menu_by_ids',
  '/add_country', '/edit_country', '/save_country_details', '/update_country_details', '/update_country_status',
  '/add_region', '/edit_region', '/save_region_details', '/update_region_details', '/update_region_status',
  '/add_category', '/edit_category', '/save_category_details', '/update_category_details', '/update_category_status',
  '/add_unit', '/edit_unit', '/save_unit_details', '/update_unit_details', '/update_unit_status',
  '/add_product', '/edit_product', '/save_product_details', '/update_product_details', '/update_product_status',
]);
export const admin_management_paths = new Set([
  '/admin_lists', '/add_admin', '/edit_admin', '/save_admin_details', '/update_admin_details', '/update_admin_status', '/reset_admin_password',
]);

export const action_routes = {
  '/save_admin_details': '/add_admin',
  '/update_admin_details': '/edit_admin',
  '/update_admin_status': '/edit_admin',
  '/reset_admin_password': '/edit_admin',
  '/save_menu_details': '/add_menu',
  '/update_menu_details': '/edit_menu',
  '/update_menu_status': '/edit_menu',
  '/get_menu_by_ids': '/menu_list',
  '/save_category_details': '/add_category',
  '/update_category_details': '/edit_category',
  '/update_category_status': '/edit_category',
  '/save_unit_details': '/add_unit',
  '/update_unit_details': '/edit_unit',
  '/update_unit_status': '/edit_unit',
  '/save_warehouse_details': '/add_warehouse',
  '/update_warehouse_details': '/edit_warehouse',
  '/update_warehouse_status': '/edit_warehouse',
  '/save_storage_zone_details': '/add_storage_zone',
  '/get_storage_types': ['/add_storage_zone', '/edit_storage_zone'],
  '/update_storage_zone_details': '/edit_storage_zone',
  '/update_storage_zone_status': '/edit_storage_zone',
  '/save_product_details': '/add_product',
  '/update_product_details': '/edit_product',
  '/update_product_status': '/edit_product',
  '/save_product_price': '/update_product_price',
  '/save_city_details': '/add_city',
  '/update_city_details': '/edit_city',
  '/update_city_status': '/edit_city',
  '/save_supplier_details': '/add_supplier',
  '/update_supplier_details': '/edit_supplier',
  '/update_supplier_status': '/edit_supplier',
  '/get_city_procurement_settings': ['/add_purchase_order', '/edit_purchase_order'],
  '/save_purchase_order': '/add_purchase_order',
  '/update_purchase_order': '/edit_purchase_order',
  '/confirm_stock_receiving': '/receive_stock',
  '/confirm_stock_adjustment': '/adjust_stock',
  '/confirm_wastage': '/register_wastage',
  '/confirm_quality_inspection': '/inspect_quality_hold',
  '/confirm_storage_transfer': '/transfer_stock',
  '/quality_inspection_list': '/quality_hold_list',
  '/save_customer_details': '/add_customer',
  '/update_customer_details': '/edit_customer',
  '/update_customer_status': '/edit_customer',
  '/save_customer_address': '/add_customer_address',
  '/update_customer_address': '/edit_customer_address',
  '/set_default_customer_address': '/edit_customer_address',
  '/update_customer_address_status': '/edit_customer_address',
  '/save_delivery_zone': '/add_delivery_zone',
  '/update_delivery_zone': '/edit_delivery_zone',
  '/update_delivery_zone_status': '/edit_delivery_zone',
  '/get_delivery_zone_by_location': ['/add_customer_address', '/edit_customer_address', '/delivery_zone_details'],
  '/get_city_delivery_zones': ['/add_customer_address', '/edit_customer_address', '/add_delivery_zone', '/edit_delivery_zone', '/delivery_zone_details'],
  '/save_delivery_route': '/add_delivery_route',
  '/update_delivery_route': '/edit_delivery_route',
  '/update_delivery_route_status': '/edit_delivery_route',
  '/save_district_details': '/add_district',
  '/update_district_details': '/edit_district',
  '/update_district_status': '/edit_district',
  '/save_customer_order_draft': '/add_customer_order',
  '/update_customer_order_draft': '/edit_customer_order',
  '/get_customer_order_quote': ['/add_customer_order', '/edit_customer_order'],
  '/get_order_customers': ['/add_customer_order', '/edit_customer_order'],
  '/get_order_customer_options': ['/add_customer_order', '/edit_customer_order'],
  '/get_order_products': ['/add_customer_order', '/edit_customer_order'],
  '/save_country_details': '/add_country',
  '/update_country_details': '/edit_country',
  '/update_country_status': '/edit_country',
  '/save_region_details': '/add_region',
  '/update_region_details': '/edit_region',
  '/update_region_status': '/edit_region',
};

export function csrf_protect(req, res, next) {
  if (!req.session.csrf_token) req.session.csrf_token = randomBytes(32).toString('hex');
  res.locals.csrf_token = req.session.csrf_token;
  if (!unsafe_methods.has(req.method)) return next();

  const sent = Buffer.from(String(req.body?._csrf || req.get('x-csrf-token') || ''));
  const expected = Buffer.from(req.session.csrf_token);
  if (sent.length === expected.length && timingSafeEqual(sent, expected)) return next();

  req.log.warn({ event: 'csrf_rejected', path: req.path }, 'csrf token mismatch');
  const message = 'Your form expired. Reload the page and try again.';
  if (req.xhr || req.is('application/json')) return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message }, request_id: req.id });
  return res.status(403).render('pages/error', { title: 'Forbidden', status: 403, message });
}

export async function require_admin(req, res, next) {
  const admin_id = req.session.admin_id;
  if (!admin_id) {
    if (req.xhr) return res.status(401).json({ success: false, error: { code: 'SESSION_EXPIRED', message: 'Please sign in again' } });
    return res.redirect('/login');
  }

  const [admin, menus] = await Promise.all([
    Admin.findById(admin_id).select('name email_normalized type is_active auth_version url_array additional_url_array country_id region_id can_view_all_regions').lean(),
    Menu.find({ status: 1 }).select('title type parent_menu url icon is_hidden').sort({ sort_order: 1, title: 1 }).lean(),
  ]);

  if (!admin || !admin.is_active || admin.auth_version !== req.session.auth_version) {
    req.log.info({ event: 'admin_session_revoked', admin_id }, 'session no longer valid');
    return req.session.destroy(() => {
      if (req.xhr) return res.status(401).json({ success: false, error: { code: 'SESSION_EXPIRED', message: 'Please sign in again' } });
      return res.redirect('/login');
    });
  }

  const path = req.path.toLowerCase().replace(/\/+$/, '') || '/';
  if (path === '/logout') return next();
  const global = admin.type === 0 && admin.can_view_all_regions === true && admin.country_id == null && admin.region_id == null;
  let scope = { global };
  if (!global) {
    if (![0, 1].includes(admin.type) || admin.can_view_all_regions === true || !mongoose.isObjectIdOrHexString(admin.country_id) || !mongoose.isObjectIdOrHexString(admin.region_id)) return deny_admin(req, res, 'An active regional assignment is required.');
    const [region, country] = await Promise.all([
      Region.exists({ _id: admin.region_id, country_id: admin.country_id, is_active: true }),
      Country.exists({ _id: admin.country_id, is_active: true }),
    ]);
    if (!region || !country) return deny_admin(req, res, 'An active regional assignment is required.');
    const fields = { country_id: admin.country_id, region_id: admin.region_id };
    scope = { global, ...fields, city_ids: await City.distinct('_id', fields) };
    if (global_only_paths.has(path)) return deny_admin(req, res, 'Global administrator access is required.');
    if (admin.type !== 0 && admin_management_paths.has(path)) return deny_admin(req, res, 'Administrator access is required.');
  }
  admin.can_view_all_regions = global;
  const active_ids = new Set(menus.map((menu) => String(menu._id)));
  const granted_ids = new Set([...admin.url_array, ...(admin.additional_url_array || [])].map(String));
  const usable = menus.filter((menu) =>
    (!menu.parent_menu || active_ids.has(String(menu.parent_menu))) &&
    (global || !global_only_paths.has(menu.url)) &&
    (admin.type === 0 || !admin_management_paths.has(menu.url)) &&
    (admin.type === 0 || granted_ids.has(String(menu._id)) || menu.type === 'parent'),
  );
  const allowed_menus = usable.filter((menu) => menu.url && (admin.type === 0 || granted_ids.has(String(menu._id))));

  const required_urls = [action_routes[path] || path].flat();
  const allowed = admin.type === 0 || always_allowed_paths.has(path) || allowed_menus.some((menu) =>
    required_urls.some((url) => url === menu.url || url.startsWith(`${menu.url}/`)),
  );
  if (!allowed) {
    req.log.warn({ event: 'admin_access_denied', admin_id, path: req.path }, 'menu not granted');
    const message = 'You do not have access to this page.';
    if (req.xhr || req.is('application/json')) return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message }, request_id: req.id });
    return res.status(403).render('pages/error', { title: 'Forbidden', status: 403, message });
  }

  const menu_tree = [];
  for (const parent of usable) {
    if (parent.type !== 'parent' || parent.is_hidden) continue;
    const children = usable.filter((menu) => menu.type === 'child' && !menu.is_hidden && String(menu.parent_menu) === String(parent._id));
    const parent_link = parent.url && (admin.type === 0 || granted_ids.has(String(parent._id)));
    if (children.length || parent_link) menu_tree.push({ ...parent, url: parent_link ? parent.url : null, children });
  }

  req.session.admin_type = admin.type;
  req.session.country_id = admin.country_id ? String(admin.country_id) : null;
  req.session.region_id = admin.region_id ? String(admin.region_id) : null;
  req.session.can_view_all_regions = global;
  req.session.permissions = {
    menu_ids: allowed_menus.filter((menu) => !menu.is_hidden).map((menu) => String(menu._id)),
    additional_menu_ids: allowed_menus.filter((menu) => menu.is_hidden).map((menu) => String(menu._id)),
    allowed_urls: allowed_menus.map((menu) => menu.url),
    menu_tree: menu_tree.map((parent) => ({ title: parent.title, url: parent.url, children: parent.children.map((child) => ({ title: child.title, url: child.url })) })),
  };

  req.admin = admin;
  res.locals.admin = admin;
  res.locals.menu_tree = menu_tree;
  res.locals.allowed_urls = new Set(allowed_menus.map((menu) => menu.url));
  return regional_context.run(scope, next);
}

function deny_admin(req, res, message) {
  if (req.xhr || req.is('application/json')) return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message }, request_id: req.id });
  return res.status(403).render('pages/error', { title: 'Forbidden', status: 403, message });
}

export function require_global_admin(req, res, next) {
  if (req.admin?.can_view_all_regions === true) return next();
  return deny_admin(req, res, 'Global administrator access is required.');
}
export function require_general_admin(req, res, next) {
  if (req.admin?.type === 0) return next();
  req.log.warn({ event: 'admin_access_denied', admin_id: req.session.admin_id, path: req.path }, 'type 0 only');
  const message = 'Only an Admin can manage administrators and menus.';
  if (req.xhr || req.is('application/json')) return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message }, request_id: req.id });
  return res.status(403).render('pages/error', { title: 'Forbidden', status: 403, message });
}
