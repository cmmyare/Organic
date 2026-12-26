import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { request_id_middleware } from '../shared/utils/request_id.js';
import { create_health_router } from '../shared/utils/health_router.js';
import { brand } from '../shared/constants/brand.js';
import { csrf_protect } from './middleware/auth.js';
import admin_routes from './routes/admin.js';
import menu_routes from './routes/menu.js';
import category_routes from './routes/category.js';
import unit_routes from './routes/unit.js';
import warehouse_routes from './routes/warehouse.js';
import storage_zone_routes from './routes/storage_zone.js';
import product_routes from './routes/product.js';
import product_price_routes from './routes/product_price.js';
import city_routes from './routes/city.js';
import supplier_routes from './routes/supplier.js';
import purchase_order_routes from './routes/purchase_order.js';
import stock_receipt_routes from './routes/stock_receipt.js';
import inventory_routes from './routes/inventory.js';
import geography_routes from './routes/geography.js';
import customer_routes from './routes/customer.js';
import customer_order_routes from './routes/customer_order.js';
import delivery_zone_routes from './routes/delivery_zone.js';
import delivery_route_routes from './routes/delivery_route.js';
import district_routes from './routes/district.js';

const admin_dir = path.dirname(fileURLToPath(import.meta.url));
const node_modules_dir = path.join(admin_dir, '..', 'node_modules');
const session_cookie_name = 'origin_admin_sid';

export function create_admin_app({
  logger,
  checks = {},
  trust_proxy = false,
  session_store,
  session_secret,
  secure_cookie = false,
  session_idle_ms = 15 * 60 * 1000,
  timezone = 'Africa/Mogadishu',
  map_tile_url = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  map_attribution = '© OpenStreetMap contributors',
}) {
  const app = express();
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  app.disable('x-powered-by');
  app.set('trust proxy', trust_proxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(admin_dir, 'views'));
  app.set('session_cookie_name', session_cookie_name);
  const date_format = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });
  app.locals.timezone = timezone;
  app.locals.map_tile_url = map_tile_url;
  app.locals.map_attribution = map_attribution;
  app.locals.format_date = (date) => (date ? date_format.format(date) : '—');
  app.locals.format_qty = (qty, unit) => {
    if (!unit || !Number.isSafeInteger(qty)) return '—';
    return `${Number((qty / unit.conversion_factor).toFixed(3))} ${unit.code}`;
  };
  app.locals.decimal_amount = (value) => {
    const integer = BigInt(value);
    return String(integer / 100n) + '.' + String(integer % 100n).padStart(2, '0');
  };
  app.locals.format_inventory_qty = (quantity, factor, code) => {
    if (!Number.isFinite(quantity) || !factor || !code) return '—';
    return (quantity / factor).toLocaleString('en-US', { maximumFractionDigits: 9 }) + ' ' + code;
  };
  app.locals.format_money = (cents, currency = 'USD') => {
    if (!Number.isSafeInteger(cents)) return 'Not Set';
    const amount = Math.abs(cents);
    let prefix = `${currency} `;
    if (currency === 'USD') prefix = '$';
    if (cents < 0) prefix = '-' + prefix;
    return `${prefix}${Math.floor(amount / 100).toLocaleString('en-US')}.${String(amount % 100).padStart(2, '0')}`;
  };

  app.use(request_id_middleware);
  app.use(pinoHttp({ logger, genReqId: (req) => req.id, autoLogging: { ignore: (req) => req.url.startsWith('/health') } }));
  const map_tile_origin = 'https://' + map_tile_url.split('/')[2].replace('{s}', '*');
  app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', map_tile_origin] } } }));

  app.use(create_health_router({ service: 'origin-admin', checks }));
  app.use('/public', express.static(path.join(admin_dir, 'public'), { maxAge: '1h' }));
  app.use('/vendor/bootstrap', express.static(path.join(node_modules_dir, 'bootstrap', 'dist'), { maxAge: '7d' }));
  app.use('/vendor/jquery', express.static(path.join(node_modules_dir, 'jquery', 'dist'), { maxAge: '7d' }));
  app.use('/vendor/select2', express.static(path.join(node_modules_dir, 'select2', 'dist'), { maxAge: '7d' }));

  app.use('/vendor/leaflet', express.static(path.join(node_modules_dir, 'leaflet', 'dist'), { maxAge: '7d' }));

  app.use(express.urlencoded({ extended: false, limit: '20kb' }));
  app.use('/confirm_stock_receiving', express.json({ limit: '128kb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(session({
    name: session_cookie_name,
    store: session_store,
    secret: session_secret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, secure: secure_cookie, sameSite: 'lax', maxAge: session_idle_ms },
  }));

  app.use((req, res, next) => {
    res.locals.brand = brand;
    res.locals.request_id = req.id;
    res.locals.current_path = req.path;
    res.locals.admin = null;
    res.locals.allowed_urls = new Set();
    res.locals.menu_tree = [];
    next();
  });
  app.use(csrf_protect);

  admin_routes(app);
  menu_routes(app);
  category_routes(app);
  unit_routes(app);
  warehouse_routes(app);
  storage_zone_routes(app);
  product_routes(app);
  product_price_routes(app);
  city_routes(app);
  supplier_routes(app);
  purchase_order_routes(app);
  stock_receipt_routes(app);
  inventory_routes(app);
  geography_routes(app);
  customer_routes(app);
  delivery_zone_routes(app);
  delivery_route_routes(app);
  district_routes(app);
  customer_order_routes(app);

  app.use((req, res) => {
    res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'The page you requested does not exist.' });
  });

  app.use((error, req, res, _next) => {
    req.log.error({ err: error }, 'unhandled admin error');
    res.status(500).render('pages/error', { title: 'Error', status: 500, message: 'Something went wrong. Please try again.' });
  });

  return app;
}
