import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';

const unsafe_methods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const always_allowed_paths = new Set(['/', '/dashboard', '/logout']);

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
    Admin.findById(admin_id).select('name email_normalized type is_active auth_version url_array additional_url_array').lean(),
    Menu.find({ status: 1 }).select('title type parent_menu url icon is_hidden').sort({ sort_order: 1, title: 1 }).lean(),
  ]);

  if (!admin || !admin.is_active || admin.auth_version !== req.session.auth_version) {
    req.log.info({ event: 'admin_session_revoked', admin_id }, 'session no longer valid');
    return req.session.destroy(() => {
      if (req.xhr) return res.status(401).json({ success: false, error: { code: 'SESSION_EXPIRED', message: 'Please sign in again' } });
      return res.redirect('/login');
    });
  }

  const active_ids = new Set(menus.map((menu) => String(menu._id)));
  const granted_ids = new Set([...admin.url_array, ...(admin.additional_url_array || [])].map(String));
  const usable = menus.filter((menu) =>
    (!menu.parent_menu || active_ids.has(String(menu.parent_menu))) &&
    (admin.type === 0 || granted_ids.has(String(menu._id)) || menu.type === 'parent'),
  );
  const allowed_menus = usable.filter((menu) => menu.url && (admin.type === 0 || granted_ids.has(String(menu._id))));

  const required_urls = [action_routes[req.path] || req.path].flat();
  const allowed = admin.type === 0 || always_allowed_paths.has(req.path) || allowed_menus.some((menu) =>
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
  return next();
}

export function require_general_admin(req, res, next) {
  if (req.admin?.type === 0) return next();
  req.log.warn({ event: 'admin_access_denied', admin_id: req.session.admin_id, path: req.path }, 'type 0 only');
  const message = 'Only an Admin can manage administrators and menus.';
  if (req.xhr || req.is('application/json')) return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message }, request_id: req.id });
  return res.status(403).render('pages/error', { title: 'Forbidden', status: 403, message });
}
