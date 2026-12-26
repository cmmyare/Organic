import { createHash, randomBytes } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { get_config } from '../../shared/config/env.js';
import { Admin } from '../../shared/models/admin.js';
import { Category } from '../../shared/models/category.js';
import { City } from '../../shared/models/city.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { CustomerOrder, customer_order_statuses } from '../../shared/models/customer_order.js';
import { DeliveryRoute } from '../../shared/models/delivery_route.js';
import { District } from '../../shared/models/district.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { Menu } from '../../shared/models/menu.js';
import { Product } from '../../shared/models/product.js';
import { ProductPrice } from '../../shared/models/product_price.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';
import { StockReceipt } from '../../shared/models/stock_receipt.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Supplier } from '../../shared/models/supplier.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';

const stages = ['setup', 'districts', 'purchases', 'receipts', 'customers', 'orders'];
const { values: options } = parseArgs({ options: { database: { type: 'string' }, stage: { type: 'string' }, verify: { type: 'boolean' } } });
const config = get_config();
const database = new URL(config.MONGO_URI).pathname.slice(1);
const admin_url = `http://127.0.0.1:${config.ADMIN_PORT}`;
const day = 86_400_000;

if (config.NODE_ENV !== 'development' || !options.database || options.database !== database || /prod|live|staging/i.test(database)) {
  console.error(`Refused. Demo data needs NODE_ENV=development and --database set to the development database in MONGO_URI (now "${database}").`);
  process.exit(1);
}
if (options.stage && !stages.includes(options.stage)) {
  console.error(`Choose a stage: ${stages.join(', ')}.`);
  process.exit(1);
}

const counts = {};
const sessions = new Map();
let password;

function record(kind, created) {
  counts[kind] ??= { created: 0, reused: 0 };
  if (created) counts[kind].created += 1;
  else counts[kind].reused += 1;
}

async function demo_password() {
  const text = await readFile('.env.demo', 'utf8').catch(() => '');
  const saved = /^DEMO_ADMIN_PASSWORD=(.+)$/m.exec(text);
  if (saved) return saved[1].trim();
  const created = randomBytes(18).toString('base64url');
  await appendFile('.env.demo', `DEMO_ADMIN_PASSWORD=${created}\n`);
  return created;
}

async function sign_in(email) {
  const page = await fetch(admin_url + '/login');
  const cookie = page.headers.getSetCookie()[0].split(';')[0];
  const token = /name="_csrf" value="([^"]+)"/.exec(await page.text())[1];
  const login = await fetch(admin_url + '/login', { method: 'POST', redirect: 'manual', headers: { cookie },
    body: new URLSearchParams({ _csrf: token, email, password }) });
  if (login.status !== 302) throw new Error(`Demo sign-in failed for ${email}. Check that the admin server uses the "${database}" database.`);
  const session = login.headers.getSetCookie()[0].split(';')[0];
  const dashboard = await fetch(admin_url + '/dashboard', { headers: { cookie: session } });
  const csrf = /name="csrf-token" content="([^"]+)"/.exec(await dashboard.text())[1];
  return { cookie: session, 'x-csrf-token': csrf, 'x-requested-with': 'XMLHttpRequest', 'content-type': 'application/json' };
}

async function send(path, body, email = 'demo.global@origin.test') {
  if (!sessions.has(email)) sessions.set(email, await sign_in(email));
  const response = await fetch(admin_url + path, { method: 'POST', headers: sessions.get(email), body: JSON.stringify(body) });
  const result = await response.json();
  if (!result.success) throw new Error(`${path} ${response.status}: ${JSON.stringify(result.error)}`);
  return result.data;
}

async function ensure(kind, find, path, body) {
  const existing = await find();
  record(kind, !existing);
  if (existing) return existing;
  await send(path, body);
  const created = await find();
  if (!created) throw new Error(`${path} reported success but the ${kind} record was not found.`);
  return created;
}

function demo_key(label) {
  const hash = createHash('md5').update(label).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20)].join('-');
}

function day_text(offset) {
  return new Date(Date.now() + 3 * 3_600_000 + offset * day).toISOString().slice(0, 10);
}

const read_urls = ['/dashboard', '/stock_overview', '/inventory_batch_list', '/inventory_batch_details', '/quality_hold_list', '/expiry_monitoring',
  '/stock_movement_list', '/stock_movement_details', '/customer_list', '/customer_details', '/customer_address_list', '/delivery_zone_list', '/delivery_zone_details',
  '/district_list', '/delivery_route_list', '/customer_order_list', '/customer_order_details'];
const edit_urls = [...read_urls, '/adjust_stock', '/stock_adjustment_list', '/stock_adjustment_details', '/register_wastage', '/wastage_list',
  '/wastage_details', '/inspect_quality_hold', '/quality_inspection_details', '/add_customer', '/edit_customer', '/add_customer_address', '/edit_customer_address',
  '/add_delivery_zone', '/edit_delivery_zone', '/add_district', '/edit_district', '/add_delivery_route', '/edit_delivery_route', '/add_customer_order', '/edit_customer_order', '/confirm_customer_order', '/cancel_customer_order'];
const district_urls = ['/district_list', '/add_district', '/edit_district', '/delivery_route_list', '/add_delivery_route', '/edit_delivery_route'];
const day_11_urls = ['/customer_order_list', '/add_customer_order', '/edit_customer_order', '/customer_order_details', '/confirm_customer_order', '/cancel_customer_order'];
const day_10_urls = ['/customer_list', '/add_customer', '/edit_customer', '/customer_details', '/customer_address_list', '/add_customer_address', '/edit_customer_address',
  '/delivery_zone_list', '/add_delivery_zone', '/edit_delivery_zone', '/delivery_zone_details'];

async function ensure_admins(south, central) {
  if (!await Admin.exists({ email_normalized: 'demo.global@origin.test' })) {
    await Admin.create({ name: 'ORIGIN DEMO Global Admin', email_normalized: 'demo.global@origin.test',
      password: createHash('md5').update(password).digest('hex'), type: 0, can_view_all_regions: true });
    record('admin', true);
  } else record('admin', false);
  const accounts = [
    ['ORIGIN DEMO South Regional Admin', 'demo.south@origin.test', 0, south, []],
    ['ORIGIN DEMO Central Regional Admin', 'demo.central@origin.test', 0, central, []],
    ['ORIGIN DEMO South Read Only', 'demo.south.readonly@origin.test', 1, south, read_urls],
    ['ORIGIN DEMO South Editor', 'demo.south.editor@origin.test', 1, south, edit_urls],
  ];
  for (const [name, email, type, city, urls] of accounts) {
    const menus = await Menu.find({ url: { $in: urls } }).select('_id').lean();
    const body = { name, email, phone: '', type, can_view_all_regions: false, country_id: String(city.country_id),
      region_id: String(city.region_id), menu_ids: menus.map((menu) => String(menu._id)) };
    const admin = await ensure('admin', () => Admin.findOne({ email_normalized: email }).lean(), '/save_admin_details', { ...body, password });
    const granted = [...admin.url_array, ...admin.additional_url_array].map(String).sort();
    if (type === 1 && String(granted) !== String(body.menu_ids.sort())) await send('/update_admin_details', { ...body, id: String(admin._id) });
  }
}

async function find_locations() {
  const [south, central] = await Promise.all([
    City.findOne({ name_en: 'Mogadishu', is_active: true }).lean(), City.findOne({ name_en: /^Ga+lka+cyo$/i, is_active: true }).lean(),
  ]);
  if (!south?.region_id || !central?.region_id || south.region_id.equals(central.region_id)) {
    throw new Error('Create active Mogadishu and Gaalkacyo cities in two different regions first.');
  }
  return { south, central };
}

const district_plans = {
  south: ['Hodan', 'Hawlwadaag', 'Warta Nabada', 'Wadajir', 'Dayniile', 'Hamar Weyne', 'Boondheere', 'Abdiaziz'],
  central: ['Garsoor', 'Israac'],
};

// Boondheere and Abdiaziz have no route, so delivery is unavailable there.
const route_plans = [
  { city: 'south', from: 'Hodan', to: 'Hodan', fee: '0.50' }, { city: 'south', from: 'Hodan', to: 'Hawlwadaag', fee: '1.00' },
  { city: 'south', from: 'Hodan', to: 'Warta Nabada', fee: '1.50' }, { city: 'south', from: 'Hodan', to: 'Wadajir', fee: '1.50' },
  { city: 'south', from: 'Hodan', to: 'Dayniile', fee: '2.00' }, { city: 'south', from: 'Hodan', to: 'Hamar Weyne', fee: '1.25', is_active: false },
  { city: 'south', from: 'Hawlwadaag', to: 'Hodan', fee: '1.20' }, { city: 'central', from: 'Garsoor', to: 'Israac', fee: '1.00' },
];

async function ensure_district(city, name) {
  return ensure('district', () => District.findOne({ city_id: city._id, name }).lean(), '/save_district_details', { city_id: String(city._id), name, is_active: true });
}

async function ensure_warehouse(city, name, district) {
  const city_id = String(city._id);
  const district_id = String(district._id);
  const warehouse = await ensure('warehouse', () => Warehouse.findOne({ city_id, name }).lean(), '/save_warehouse_details', { city_id, district_id, name });
  if (warehouse.district_id) return warehouse;
  const { address, contact_name, contact_phone, description } = warehouse;
  await send('/update_warehouse_details', { id: String(warehouse._id), city_id, district_id, name, address, contact_name, contact_phone, description });
  record('warehouse_district', true);
  return Warehouse.findById(warehouse._id).lean();
}

async function setup_districts(cities) {
  for (const [key, names] of Object.entries(district_plans)) {
    for (const name of names) await ensure_district(cities[key], name);
  }
  for (const plan of route_plans) {
    const city_id = String(cities[plan.city]._id);
    const source = await District.findOne({ city_id, name: plan.from }).lean();
    const destination = await District.findOne({ city_id, name: plan.to }).lean();
    const route = { city_id, source_district_id: String(source._id), destination_district_id: String(destination._id) };
    await ensure('delivery_route', () => DeliveryRoute.findOne(route).lean(), '/save_delivery_route', { ...route, delivery_fee: plan.fee, is_active: plan.is_active !== false });
  }
}

async function setup_day_09(south) {
  let city = await ensure('city', () => City.findOne({ code: 'DEMO-D09' }).lean(), '/save_city_details', {
    country_id: String(south.country_id), region_id: String(south.region_id), name_en: 'ORIGIN DEMO D09 City', name_so: 'ORIGIN DEMO D09 Magaalo',
    code: 'DEMO-D09', timezone: south.timezone, is_active: true, charges: [],
    storage_types: [{ name: 'Demo Dry Storage', is_active: true }, { name: 'Demo Quality Hold', is_active: true }],
  });
  if (!city.adjustment_reasons.length && !city.wastage_reasons.length) {
    await send('/update_city_details', { id: String(city._id), revision: city.procurement_revision, country_id: String(city.country_id),
      region_id: String(city.region_id), name_en: city.name_en, name_so: city.name_so, code: city.code, timezone: city.timezone, is_active: true, charges: [],
      adjustment_reasons: [{ name: 'Demo Recount', is_active: true }], wastage_reasons: [{ name: 'Demo Damaged Stock', is_active: true }],
      expiry_warning_days: 5, require_adjustment_notes: true, require_wastage_notes: true });
    city = await City.findById(city._id).lean();
  }
  const city_id = String(city._id);
  const warehouse = await ensure_warehouse(city, 'ORIGIN DEMO D09 Warehouse', await ensure_district(city, 'ORIGIN DEMO D09 District'));
  for (const [index, name] of ['ORIGIN DEMO D09 Dry Zone', 'ORIGIN DEMO D09 Hold Zone'].entries()) {
    await ensure('storage_zone', () => StorageZone.findOne({ warehouse_id: warehouse._id, name }).lean(), '/save_storage_zone_details',
      { warehouse_id: String(warehouse._id), name, storage_type_id: String(city.storage_types[index]._id) });
  }
  await ensure('supplier', () => Supplier.findOne({ name: 'ORIGIN DEMO D09 Supplier' }).lean(), '/save_supplier_details', {
    name: 'ORIGIN DEMO D09 Supplier', contact_name: 'Demo Contact', location: 'Demo Market', phone: '+252610009001', supplier_type: 0, is_active: true, city_ids: [city_id] });

  const [pcs, kg, fruits, vegetables] = await Promise.all([Unit.findOne({ code: 'PCS' }).lean(), Unit.findOne({ code: 'KG' }).lean(),
    Category.findOne({ name_en: 'Fruits' }).lean(), Category.findOne({ name_en: 'Vegetables' }).lean()]);
  if (!pcs || !kg || !fruits || !vegetables) throw new Error('Run npm run seed:master_data first. PCS, KG, Fruits and Vegetables are required.');
  const products = [
    ['ORIGIN DEMO D09 Mango', 'DEMO-D09-MANGO', fruits, pcs, 1, '0.50', '0.40'],
    ['ORIGIN DEMO D09 Potato', 'DEMO-D09-POTATO', vegetables, kg, 500, '1.00', '0.80'],
    ['ORIGIN DEMO D09 Expiry Mango', 'DEMO-D09-EXPIRY', fruits, pcs, 1, '0.50', '0.40'],
  ];
  for (const [name, sku, category, unit, step, retail_price, wholesale_price] of products) {
    const product = await ensure('product', () => Product.findOne({ sku }).lean(), '/save_product_details', {
      name_en: name, name_so: name, sku, category_id: String(category._id), selling_unit_id: String(unit._id), minimum_qty_base: step,
      increment_qty_base: step, low_stock_threshold_base: 0, allow_one_time_order: true, allow_recurring_order: true, allow_business_order: true });
    await ensure('product_price', () => ProductPrice.findOne({ product_id: product._id, city_id, price_type: 'RETAIL' }).lean(), '/save_product_price', {
      product_id: String(product._id), city_id, retail_price, wholesale_price, change_reason: 'ORIGIN DEMO D09 starting price' });
  }
}

const purchase_plans = [
  { notes: 'ORIGIN DEMO D09 PO-A accepted stock', date: 0, items: [['DEMO-D09-MANGO', '120', '0.30'], ['DEMO-D09-POTATO', '100', '0.60']] },
  { notes: 'ORIGIN DEMO D09 PO-B potato on hold', date: 0, items: [['DEMO-D09-POTATO', '100', '0.60']] },
  { notes: 'ORIGIN DEMO D09 PO-C expiry fixtures', date: -4, items: [['DEMO-D09-EXPIRY', '100', '0.30']] },
];

async function create_purchases() {
  const city = await City.findOne({ code: 'DEMO-D09' }).lean();
  const [warehouse, supplier, pcs, kg] = await Promise.all([Warehouse.findOne({ city_id: city._id }).lean(),
    Supplier.findOne({ name: 'ORIGIN DEMO D09 Supplier' }).lean(), Unit.findOne({ code: 'PCS' }).lean(), Unit.findOne({ code: 'KG' }).lean()]);
  for (const plan of purchase_plans) {
    const items = [];
    for (const [sku, quantity, unit_cost] of plan.items) {
      const product = await Product.findOne({ sku }).lean();
      const unit = product.selling_unit_id.equals(kg._id) ? kg : pcs;
      items.push({ product_id: String(product._id), purchase_unit_id: String(unit._id), quantity, unit_cost });
    }
    await ensure('purchase_order', () => PurchaseOrder.findOne({ city_id: city._id, notes: plan.notes }).lean(), '/save_purchase_order', {
      intent: 'confirm', purchase_date: day_text(plan.date), procurement_revision: city.procurement_revision, city_id: String(city._id),
      warehouse_id: String(warehouse._id), supplier_id: String(supplier._id), notes: plan.notes, items, charges: [] });
  }
}

const receipt_plans = [
  { purchase: 0, label: 'D09 receipt A', at: 0, rows: [
    { received: '120', accepted: '115', hold: '0', rejected: '5', expiry: 14, notes: 'ORIGIN DEMO 5 PCS rejected' },
    { received: '100', accepted: '95', hold: '0', rejected: '5', expiry: 30, notes: 'ORIGIN DEMO 5 KG rejected' }] },
  { purchase: 1, label: 'D09 receipt B', at: 0, rows: [
    { received: '100', accepted: '0', hold: '95', rejected: '5', expiry: 30, notes: 'ORIGIN DEMO 95 KG held, 5 KG rejected' }] },
  { purchase: 2, label: 'D09 expiry fixture A', at: -3, rows: [{ received: '20', accepted: '20', hold: '0', rejected: '0', expiry: -1, notes: '' }] },
  { purchase: 2, label: 'D09 expiry fixture B', at: -2, rows: [{ received: '30', accepted: '30', hold: '0', rejected: '0', expiry: 4, notes: '' }] },
  { purchase: 2, label: 'D09 expiry fixture C', at: -2, rows: [{ received: '50', accepted: '50', hold: '0', rejected: '0', expiry: 9, notes: '' }] },
];

async function receive_purchases() {
  const city = await City.findOne({ code: 'DEMO-D09' }).lean();
  const warehouse = await Warehouse.findOne({ city_id: city._id }).lean();
  const dry = await StorageZone.findOne({ warehouse_id: warehouse._id, name: /Dry/ }).lean();
  const hold = await StorageZone.findOne({ warehouse_id: warehouse._id, name: /Hold/ }).lean();
  for (const plan of receipt_plans) {
    const order = await PurchaseOrder.findOne({ city_id: city._id, notes: purchase_plans[plan.purchase].notes }).lean();
    const idempotency_key = demo_key('ORIGIN DEMO ' + plan.label);
    const items = plan.rows.map((row, index) => ({
      purchase_order_item_id: String(order.items[index]._id), received_purchase_quantity: row.received, actual_quantity: row.received,
      accepted_quantity: row.accepted, hold_quantity: row.hold, rejected_quantity: row.rejected, accepted_storage_zone_id: String(dry._id),
      hold_storage_zone_id: String(hold._id), expiry_date: day_text(row.expiry), quality_notes: row.notes,
    }));
    const received_at = plan.at === 0 ? new Date(Date.now() + 3 * 3_600_000 - 60_000).toISOString().slice(0, 16) : day_text(plan.at) + 'T09:00';
    await ensure('stock_receipt', () => StockReceipt.findOne({ purchase_order_id: order._id, idempotency_key }).lean(), '/confirm_stock_receiving', {
      id: String(order._id), revision: order.revision, idempotency_key, received_at, notes: 'ORIGIN DEMO ' + plan.label, items });
  }
}

async function ensure_customer_types(city, types, [latitude, longitude]) {
  const customer_types = [...city.customer_types ?? []];
  const missing = types.filter(([name]) => !customer_types.some((type) => type.name.toLowerCase() === name.toLowerCase()));
  record('customer_type_city', missing.length > 0);
  if (!missing.length) return city;
  for (const [name, account_classification, is_active] of missing) customer_types.push({ name, account_classification, is_active });
  const charges = [];
  for (const row of city.procurement_settings) {
    let default_cents = row.default_amount_cents;
    if (row.calculation_type === 2) default_cents = row.default_percentage_bps;
    charges.push({ ...row, _id: String(row._id), default_value: (default_cents / 100).toFixed(2) });
  }
  const body = { id: String(city._id), revision: city.procurement_revision, country_id: String(city.country_id), region_id: String(city.region_id), name_en: city.name_en,
    name_so: city.name_so, code: city.code, timezone: city.timezone, is_active: city.is_active, charges, customer_types };
  if (!city.center_location) Object.assign(body, { center_latitude: latitude, center_longitude: longitude });
  await send('/update_city_details', body);
  return City.findById(city._id).lean();
}

const customer_plans = [
  { phone: '+252610001001', city: 'south', type: 'Individual', name: ['Amina', 'Demo'], addresses: [['Home', 'Hawlwadaag'], ['Office', 'Hodan']] },
  { phone: '+252610001002', city: 'south', type: 'Individual', name: ['Bashir', 'Demo'], addresses: [['Home', 'Warta Nabada']] },
  { phone: '+252610001003', city: 'south', type: 'Individual', name: ['Caasho', 'Demo'], addresses: [['Outside coverage', 'Boondheere']] },
  { phone: '+252610001004', city: 'south', type: 'Hotel', name: ['Hodan', 'Demo'], business: 'ORIGIN DEMO D10 Hotel', addresses: [['Kitchen entrance', 'Wadajir']] },
  { phone: '+252610001005', city: 'south', type: 'Restaurant', name: ['Rashid', 'Demo'], business: 'ORIGIN DEMO D10 Restaurant', addresses: [['Restaurant', 'Dayniile']] },
  { phone: '+252610001006', city: 'south', type: 'Individual', name: ['Inactive', 'Demo'], is_active: false, addresses: [] },
  { phone: '+252610001007', city: 'central', type: 'Household', name: ['Central', 'Demo'], addresses: [['Home', 'Israac']] },
];
for (let number = 11; number <= 28; number += 1) {
  customer_plans.push({ phone: '+2526100010' + number, city: 'south', type: 'Individual', name: ['Paging ' + number, 'Demo'], addresses: [] });
}

async function setup_day_10({ south, central }) {
  const cities = {
    south: await ensure_customer_types(south, [['Individual', 'PERSONAL', true], ['Hotel', 'BUSINESS', true], ['Restaurant', 'BUSINESS', true], ['Supermarket', 'BUSINESS', false]], ['2.0469', '45.3182']),
    central: await ensure_customer_types(central, [['Household', 'PERSONAL', true]], ['6.7697', '47.4308']),
  };
  for (const plan of customer_plans) {
    const city = cities[plan.city];
    const type = city.customer_types.find((row) => row.name === plan.type);
    const customer = await ensure('customer', () => Customer.findOne({ normalized_phone: plan.phone }).lean(), '/save_customer_details', {
      city_id: String(city._id), customer_type_id: String(type._id), first_name: plan.name[0], last_name: plan.name[1], phone: plan.phone, email: '',
      preferred_language: 'so', is_active: plan.is_active !== false, notes: 'ORIGIN DEMO D10 fictional customer', business_name: plan.business });
    for (const [address_name, district_name] of plan.addresses) {
      const district = await District.findOne({ city_id: city._id, name: district_name }).lean();
      if (!district) throw new Error('Run the districts stage before the customers stage.');
      const body = { customer_id: String(customer._id), district_id: String(district._id), address_name, address: 'ORIGIN DEMO D10 fictional address' };
      const address = await ensure('customer_address', () => CustomerAddress.findOne({ customer_id: customer._id, address_name }).lean(), '/save_customer_address',
        { ...body, is_default: false, is_active: true });
      if (address.district_id) continue;
      const { landmark, contact_name, contact_phone, delivery_instructions, is_default, is_active } = address;
      Object.assign(body, { id: String(address._id), landmark, contact_name, contact_phone, delivery_instructions, is_default, is_active });
      if (address.location) [body.longitude, body.latitude] = address.location.coordinates.map(String);
      await send('/update_customer_address', body);
      record('address_district', true);
    }
  }
}

async function verify_day_10() {
  const menus = await Menu.find({ url: { $in: day_10_urls } }).select('url is_hidden is_active').lean();
  console.log(`Day 10 menus registered: ${menus.length} of ${day_10_urls.length}`);
  const cities = await City.find({ 'customer_types.0': { $exists: true } }).lean();
  const city_names = {};
  console.log('Customer types');
  const types = [];
  for (const city of cities) {
    city_names[city._id] = city.name_en;
    for (const type of city.customer_types) types.push({ city: city.name_en, name: type.name, classification: type.account_classification, active: type.is_active });
  }
  console.table(types);
  const customers = await Customer.find({ normalized_phone: /^\+25261000[12]/ }).sort('created_at').lean();
  const addresses = await CustomerAddress.find({ customer_id: { $in: customers.map((row) => row._id) } }).populate('district_id', 'name').sort('created_at').lean();
  const rows = [];
  let problems = day_10_urls.length - menus.length;
  for (const customer of customers) {
    const owned = addresses.filter((row) => row.customer_id.equals(customer._id));
    const active = owned.filter((row) => row.is_active);
    const defaults = owned.filter((row) => row.is_default);
    if (defaults.length !== Math.min(1, active.length) || defaults.some((row) => !row.is_active)) problems += 1;
    if (owned.some((row) => !row.city_id.equals(customer.city_id) || !row.region_id.equals(customer.region_id))) problems += 1;
    if (!customer.first_name.startsWith('Paging')) {
      rows.push({ id: customer.unique_id, name: customer.first_name, city: city_names[customer.city_id], classification: customer.account_classification, active: customer.is_active,
        addresses: owned.length, defaults: defaults.length });
    }
  }
  console.log(`Demo customers: ${customers.length} (paging fixtures are counted but not listed)`);
  console.table(rows);
  console.table(addresses.map((row) => ({ id: row.unique_id, name: row.address_name, district: row.district_id?.name ?? 'not assigned', is_default: row.is_default })));
  console.log(`Day 10 problems found: ${problems}`);
  if (problems) process.exitCode = 1;
}

const day_11_sites = [
  { city: 'south', name: 'ORIGIN DEMO D11 Warehouse', district: 'Hodan', products: [
    ['ORIGIN DEMO D11 Mango', 'DEMO-D11-MANGO', 'Fruits', 'PCS', 1, '0.50'], ['ORIGIN DEMO D11 Potato', 'DEMO-D11-POTATO', 'Vegetables', 'KG', 500, '1.00'],
    ['ORIGIN DEMO D11 FEFO Mango', 'DEMO-D11-FEFO', 'Fruits', 'PCS', 1, '0.50'], ['ORIGIN DEMO D11 Held Mango', 'DEMO-D11-HELD', 'Fruits', 'PCS', 1, '0.50'],
    ['ORIGIN DEMO D11 Tomato', 'DEMO-D11-TOMATO', 'Vegetables', 'KG', 500, '1.20']] },
  { city: 'central', name: 'ORIGIN DEMO D11 Central Warehouse', district: 'Garsoor', products: [['ORIGIN DEMO D11 Central Mango', 'DEMO-D11-CENTRAL', 'Fruits', 'PCS', 1, '0.50']] },
];

// Each receipt row is [accepted, held, days until expiry]. The later-expiring FEFO batch is received first.
const day_11_purchases = [
  { city: 'south', label: 'mango and potato', items: [['DEMO-D11-MANGO', '60'], ['DEMO-D11-POTATO', '20']], receipts: [{ at: -2, rows: [['60', '0', 45], ['20', '0', 60]] }] },
  { city: 'south', label: 'FEFO batches', items: [['DEMO-D11-FEFO', '80']], receipts: [{ at: -3, rows: [['50', '0', 60]] }, { at: -2, rows: [['30', '0', 30]] }] },
  { city: 'south', label: 'held and expired stock', items: [['DEMO-D11-HELD', '40']], receipts: [{ at: -3, rows: [['10', '0', -1]] }, { at: -2, rows: [['10', '20', 45]] }] },
  { city: 'south', label: 'tomato', items: [['DEMO-D11-TOMATO', '30']], receipts: [{ at: -2, rows: [['30', '0', 20]] }] },
  { city: 'central', label: 'central mango', items: [['DEMO-D11-CENTRAL', '50']], receipts: [{ at: -2, rows: [['50', '0', 45]] }] },
];

const order_plans = [
  { label: 'personal draft', city: 'south', phone: '+252610001002', address: 'Home', items: [['DEMO-D11-MANGO', '12']], status: 0 },
  { label: 'personal confirmed', city: 'south', phone: '+252610001001', address: 'Home', items: [['DEMO-D11-MANGO', '4'], ['DEMO-D11-POTATO', '3.5']], status: 1 },
  { label: 'business confirmed with FEFO split', city: 'south', phone: '+252610001004', address: 'Kitchen entrance', items: [['DEMO-D11-FEFO', '40']], status: 1 },
  { label: 'business cancelled', city: 'south', phone: '+252610001005', address: 'Restaurant', items: [['DEMO-D11-MANGO', '10'], ['DEMO-D11-POTATO', '2']], status: 2 },
  { label: 'central draft', city: 'central', phone: '+252610001007', address: 'Home', items: [['DEMO-D11-CENTRAL', '24']], status: 0 },
  { label: 'district order confirmed', city: 'south', phone: '+252610001001', address: 'Home', items: [['DEMO-D11-TOMATO', '1.5'], ['DEMO-D11-POTATO', '4'], ['DEMO-D11-MANGO', '5']], status: 1 },
  { label: 'district order in the same district', city: 'south', phone: '+252610001001', address: 'Office', items: [['DEMO-D11-MANGO', '4']], status: 0 },
  { label: 'district order cancelled', city: 'south', phone: '+252610001005', address: 'Restaurant', items: [['DEMO-D11-POTATO', '2']], status: 2 },
  { label: 'district order without a route', city: 'south', phone: '+252610001003', address: 'Outside coverage', items: [['DEMO-D11-MANGO', '2']], status: 0 },
];

async function setup_day_11(cities) {
  const sites = {};
  for (const plan of day_11_sites) {
    const city = cities[plan.city];
    const city_id = String(city._id);
    const warehouse = await ensure_warehouse(city, plan.name, await ensure_district(city, plan.district));
    const zones = [];
    for (const [label, type_name] of [['Cold Zone', 'Refrigerated'], ['Hold Zone', 'Quarantine']]) {
      const type = city.storage_types.find((row) => row.name === type_name && row.is_active);
      if (!type) throw new Error(`Enable the ${type_name} storage type in ${city.name_en} first.`);
      const name = `${plan.name} ${label}`;
      zones.push(await ensure('storage_zone', () => StorageZone.findOne({ warehouse_id: warehouse._id, name }).lean(), '/save_storage_zone_details',
        { warehouse_id: String(warehouse._id), name, storage_type_id: String(type._id) }));
    }
    for (const [name, sku, category_name, unit_code, step, retail_price] of plan.products) {
      const [category, unit] = await Promise.all([Category.findOne({ name_en: category_name }).lean(), Unit.findOne({ code: unit_code }).lean()]);
      const product = await ensure('product', () => Product.findOne({ sku }).lean(), '/save_product_details', {
        name_en: name, name_so: name, sku, category_id: String(category._id), selling_unit_id: String(unit._id), minimum_qty_base: step,
        increment_qty_base: step, low_stock_threshold_base: 0, allow_one_time_order: true, allow_recurring_order: true, allow_business_order: true });
      await ensure('product_price', () => ProductPrice.findOne({ product_id: product._id, city_id, price_type: 'RETAIL' }).lean(), '/save_product_price', {
        product_id: String(product._id), city_id, retail_price, change_reason: 'ORIGIN DEMO D11 starting price' });
    }
    sites[plan.city] = { city, warehouse, zones };
  }
  const supplier = await ensure('supplier', () => Supplier.findOne({ name: 'ORIGIN DEMO D11 Supplier' }).lean(), '/save_supplier_details', {
    name: 'ORIGIN DEMO D11 Supplier', contact_name: 'Demo Contact', location: 'Demo Market', phone: '+252610011001', supplier_type: 0, is_active: true,
    city_ids: [String(cities.south._id), String(cities.central._id)] });

  for (const plan of day_11_purchases) {
    const { city, warehouse, zones } = sites[plan.city];
    const notes = 'ORIGIN DEMO D11 ' + plan.label;
    const items = [];
    for (const [sku, quantity] of plan.items) {
      const product = await Product.findOne({ sku }).lean();
      items.push({ product_id: String(product._id), purchase_unit_id: String(product.selling_unit_id), quantity, unit_cost: '0.30' });
    }
    await ensure('purchase_order', () => PurchaseOrder.findOne({ city_id: city._id, notes }).lean(), '/save_purchase_order', {
      intent: 'confirm', purchase_date: day_text(-4), procurement_revision: city.procurement_revision, city_id: String(city._id),
      warehouse_id: String(warehouse._id), supplier_id: String(supplier._id), notes, items, charges: [] });
    for (const [index, receipt] of plan.receipts.entries()) {
      const order = await PurchaseOrder.findOne({ city_id: city._id, notes }).lean();
      const idempotency_key = demo_key(`${notes} receipt ${index}`);
      const rows = receipt.rows.map(([accepted, held, expiry], row) => ({
        purchase_order_item_id: String(order.items[row]._id), received_purchase_quantity: String(Number(accepted) + Number(held)), actual_quantity: String(Number(accepted) + Number(held)),
        accepted_quantity: accepted, hold_quantity: held, rejected_quantity: '0', accepted_storage_zone_id: String(zones[0]._id), hold_storage_zone_id: String(zones[1]._id),
        expiry_date: day_text(expiry), quality_notes: 'ORIGIN DEMO D11' }));
      await ensure('stock_receipt', () => StockReceipt.findOne({ purchase_order_id: order._id, idempotency_key }).lean(), '/confirm_stock_receiving', {
        id: String(order._id), revision: order.revision, idempotency_key, received_at: day_text(receipt.at) + 'T09:00', notes, items: rows });
    }
  }

  for (const plan of order_plans) {
    const notes = 'ORIGIN DEMO D11 ' + plan.label;
    const idempotency_key = demo_key(notes);
    const customer = await Customer.findOne({ normalized_phone: plan.phone }).lean();
    if (!customer) throw new Error('Run the customers stage before the orders stage.');
    const address = await CustomerAddress.findOne({ customer_id: customer._id, address_name: plan.address }).lean();
    const items = [];
    for (const [sku, quantity] of plan.items) items.push({ product_id: String((await Product.findOne({ sku }).lean())._id), quantity });
    const body = { customer_id: String(customer._id), customer_address_id: String(address._id), warehouse_id: String(sites[plan.city].warehouse._id), notes, items };
    let order = await ensure('customer_order', () => CustomerOrder.findOne({ draft_key: idempotency_key }).lean(), '/save_customer_order_draft', { ...body, idempotency_key });
    if (plan.status > 0 && order.status === 0 && order.revision === 0) {
      const { quote_hash } = await send('/get_customer_order_quote', body);
      await send('/confirm_customer_order', { id: String(order._id), revision: 0, quote_hash, idempotency_key: demo_key(notes + ' confirm') });
      order = await CustomerOrder.findById(order._id).lean();
    }
    if (plan.status === 2 && order.status === 1) {
      await send('/cancel_customer_order', { id: String(order._id), revision: order.revision, reason: 'ORIGIN DEMO D11 cancellation example', idempotency_key: demo_key(notes + ' cancel') });
    }
  }
}

async function verify_districts() {
  const menus = await Menu.countDocuments({ url: { $in: district_urls } });
  console.log(`Day 11.1 menus registered: ${menus} of ${district_urls.length}`);
  if (menus !== district_urls.length) process.exitCode = 1;
  const districts = await District.find().populate('city_id', 'name_en').sort('created_at').lean();
  console.log('Districts');
  console.table(districts.map((row) => ({ id: row.unique_id, name: row.name, city: row.city_id?.name_en, active: row.is_active })));
  const routes = await DeliveryRoute.find().populate('source_district_id destination_district_id', 'name').sort('created_at').lean();
  console.log('Delivery routes');
  console.table(routes.map((row) => ({ from: row.source_district_id?.name, to: row.destination_district_id?.name, fee_cents: row.delivery_fee_cents, currency: row.currency, active: row.is_active })));
  const warehouses = await Warehouse.find().populate('city_id', 'name_en').populate('district_id', 'name').sort('code').lean();
  console.log('Warehouses');
  console.table(warehouses.map((row) => ({ code: row.code, name: row.name, city: row.city_id?.name_en, district: row.district_id?.name ?? 'not assigned', active: row.is_active })));
}

async function verify_day_11() {
  const menus = await Menu.countDocuments({ url: { $in: day_11_urls } });
  console.log(`Day 11 menus registered: ${menus} of ${day_11_urls.length}`);
  let problems = day_11_urls.length - menus;
  const orders = await CustomerOrder.find().sort('created_at').lean();
  const expected = {};
  for (const order of orders) {
    for (const item of order.items) {
      let allocated = 0;
      for (const row of item.allocations) {
        allocated += row.quantity_base;
        if (order.status === 1) expected[row.batch_id] = (expected[row.batch_id] ?? 0) + row.quantity_base;
      }
      if (order.confirmed_at && allocated !== item.quantity_base) problems += 1;
    }
  }
  console.log('Customer orders');
  console.table(orders.map((row) => ({ id: row.unique_id, customer: row.customer_snapshot.unique_id, city: row.city_name, route: row.route_snapshot && `${row.route_snapshot.source_district_name} → ${row.route_snapshot.destination_district_name}`,
    fee_cents: row.delivery_fee_cents, total_cents: row.total_amount_cents,
    status: customer_order_statuses[row.status], batches: row.items.flatMap((item) => item.allocations.map((part) => `${part.batch_code}:${part.quantity_base}`)).join(' '), notes: row.notes })));
  const ledger = {};
  for (const row of await StockMovement.find({ reference_type: 'customer_order' }).lean()) {
    ledger[row.batch_id] = (ledger[row.batch_id] ?? 0) + row.reserved_after_base - row.reserved_before_base;
  }
  const batches = await InventoryBatch.find().sort('created_at').lean();
  for (const batch of batches) {
    const reserved = batch.reserved_quantity_base;
    if (reserved !== (expected[batch._id] ?? 0) || reserved !== (ledger[batch._id] ?? 0) || reserved > batch.quantity_on_hand_base) problems += 1;
  }
  console.log('Day 11 batches (base units)');
  console.table(batches.filter((row) => row.sku.startsWith('DEMO-D11')).map((row) => ({ id: row.unique_id, sku: row.sku, on_hand: row.quantity_on_hand_base, reserved: row.reserved_quantity_base,
    unreserved: row.quantity_on_hand_base - row.reserved_quantity_base, quality: row.quality_status, expiry: row.expiry_date?.toISOString().slice(0, 10) })));
  console.log(`Day 11 problems found: ${problems} (reserved stock compared with orders and the movement ledger)`);
  if (problems) process.exitCode = 1;
}

async function verify() {
  const city = await City.findOne({ code: 'DEMO-D09' }).lean();
  const admins = await Admin.find({ email_normalized: /^demo\..*@origin\.test$/ }).select('email_normalized type can_view_all_regions is_active url_array additional_url_array').lean();
  console.log('Demo administrators');
  console.table(admins.map((row) => ({ email: row.email_normalized, type: row.type, global: row.can_view_all_regions, active: row.is_active, grants: row.url_array.length + row.additional_url_array.length })));
  await verify_day_10();
  await verify_districts();
  await verify_day_11();
  if (!city) return;
  const orders = await PurchaseOrder.find({ city_id: city._id }).select('unique_id status notes').lean();
  console.log('Day 09 purchases');
  console.table(orders.map((row) => ({ id: row.unique_id, status: row.status, notes: row.notes })));
  const batches = await InventoryBatch.find({ city_id: city._id }).sort('created_at').lean();
  console.log('Day 09 batches');
  console.table(batches.map((row) => ({ id: row.unique_id, sku: row.sku, on_hand: row.quantity_on_hand_base / row.selling_conversion_factor,
    unit: row.selling_unit_code, quality: row.quality_status, expiry: row.expiry_date?.toISOString().slice(0, 10) })));
}

await mongoose.connect(config.MONGO_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
try {
  console.log(`Target database: ${database}`);
  if (options.verify) await verify();
  else {
    password = await demo_password();
    const run = options.stage ? [options.stage] : stages;
    if (run.includes('setup')) {
      const { south, central } = await find_locations();
      await ensure_admins(south, central);
      await setup_day_09(south);
    }
    if (run.includes('districts')) await setup_districts(await find_locations());
    if (run.includes('customers')) {
      const cities = await find_locations();
      await ensure_admins(cities.south, cities.central);
      await setup_day_10(cities);
    }
    if (run.includes('purchases')) await create_purchases();
    if (run.includes('receipts')) await receive_purchases();
    if (run.includes('orders')) {
      const cities = await find_locations();
      await ensure_admins(cities.south, cities.central);
      await setup_day_11(cities);
    }
    console.table(counts);
    console.log('Demo administrators share the password in .env.demo (DEMO_ADMIN_PASSWORD). The file is ignored by Git.');
  }
} finally {
  await mongoose.disconnect();
}
