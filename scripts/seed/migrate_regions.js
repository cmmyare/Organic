import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { get_config } from '../../shared/config/env.js';

const args = process.argv.slice(2);
const manifest_path = args.find(arg => !arg.startsWith('--'));
const apply = args.includes('--apply');
const manifest = manifest_path ? JSON.parse(await readFile(manifest_path, 'utf8')) : {};
if (apply && !manifest_path) throw new Error('Pass an explicitly approved mapping file.');
const collections = ['countries', 'regions', 'cities', 'admins', 'warehouses', 'storage_zones', 'suppliers', 'product_prices',
  'purchase_orders', 'stock_receipts', 'inventory_batches', 'stock_movements', 'activity_logs'];
const oid = mongoose.Types.ObjectId;

await mongoose.connect(get_config().MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
const db = mongoose.connection.db;
const session = await mongoose.startSession();
try {
  async function plan() {
    const records = {};
    for (const name of collections) {
      const projection = name === 'admins' ? { name: 1, email_normalized: 1, type: 1, is_active: 1, country_id: 1, region_id: 1, can_view_all_regions: 1 } : {};
      const rows = await db.collection(name).find({}, { projection, session }).toArray();
      records[name] = new Map(rows.map(row => [String(row._id), row]));
    }
    const pending = [];
    const unresolved = [];
    const locations = {};
    const conflicts = [];
    const changes = {};
    const assignments = manifest.city_regions ?? {};
    for (const id of Object.keys(assignments)) if (!records.cities.has(id)) throw new Error('Unknown city in manifest: ' + id);
    for (const id of Object.keys(manifest.admin_regions ?? {})) if (!records.admins.has(id)) throw new Error('Unknown administrator in manifest: ' + id);

    function binding(region_id) {
      const region = records.regions.get(String(region_id));
      if (!region || !records.countries.has(String(region.country_id))) return null;
      return { country_id: region.country_id, region_id: region._id };
    }

    function schedule(collection, row, values) {
      if (Object.entries(values).every(([key, value]) => String(row[key]) === String(value))) return;
      changes[collection] ??= 0;
      changes[collection] += 1;
      pending.push({ collection, row, values, id: row._id });
    }

    function assign(collection, row, scope, reason) {
      const id = String(row._id);
      if (!scope) {
        unresolved.push({ collection, id, label: row.unique_id ?? row.code ?? row.name_en ?? row.name ?? row.action, reason });
        return;
      }
      if ((row.region_id && String(row.region_id) !== String(scope.region_id)) ||
          (row.country_id && String(row.country_id) !== String(scope.country_id))) {
        conflicts.push({ collection, id, reason: 'Existing geography differs from parent or approved assignment' });
        return;
      }
      locations[collection] ??= new Map();
      locations[collection].set(id, scope);
      schedule(collection, row, scope);
    }

    function same_scope(a, b) {
      if (!a || !b || String(a.country_id) !== String(b.country_id) || String(a.region_id) !== String(b.region_id)) return null;
      return a;
    }

    for (const [id, city] of records.cities) {
      const region_id = assignments[id] ?? city.region_id;
      const scope = binding(region_id);
      if (assignments[id] && !scope) throw new Error('Unknown or invalid approved region for ' + city.name_en);
      assign('cities', city, scope, 'Awaiting approved city-to-region mapping');
    }

    const bootstrap = manifest.bootstrap_admin_id;
    if (bootstrap) {
      const admin = records.admins.get(bootstrap);
      if (!admin?.is_active || admin.type !== 0 || manifest.admin_regions?.[bootstrap]) throw new Error('Bootstrap must identify one active type-0 administrator with no regional assignment in the manifest.');
      schedule('admins', admin, { country_id: null, region_id: null, can_view_all_regions: true });
    }
    for (const [id, admin] of records.admins) {
      if (id === bootstrap || (admin.type === 0 && admin.can_view_all_regions && !admin.region_id && !admin.country_id)) continue;
      const requested = manifest.admin_regions?.[id];
      const scope = binding(requested ?? admin.region_id);
      if (requested && (!scope || !records.regions.get(String(requested)).is_active || !records.countries.get(String(scope.country_id)).is_active)) {
        throw new Error('Invalid or inactive approved region for ' + admin.email_normalized);
      }
      assign('admins', admin, scope && { ...scope, can_view_all_regions: false }, 'Awaiting explicit administrator assignment');
      if (scope && admin.can_view_all_regions === true) conflicts.push({ collection: 'admins', id, reason: 'Existing global flag requires manual review' });
    }

    const at = (collection, id) => locations[collection]?.get(String(id));
    const get = (collection, id) => records[collection].get(String(id));
    for (const name of ['warehouses', 'storage_zones', 'product_prices', 'purchase_orders', 'stock_receipts', 'inventory_batches', 'stock_movements']) {
      for (const row of records[name].values()) {
        let location;
        if (name === 'warehouses' || name === 'product_prices') location = at('cities', row.city_id);
        if (name === 'storage_zones') location = at('warehouses', row.warehouse_id);
        if (name === 'purchase_orders' || name === 'stock_receipts' || name === 'inventory_batches' || name === 'stock_movements') {
          const warehouse = get('warehouses', row.warehouse_id);
          if (String(warehouse?.city_id) === String(row.city_id)) location = same_scope(at('cities', row.city_id), at('warehouses', row.warehouse_id));
        }
        if (name === 'stock_receipts' || name === 'inventory_batches') {
          const order = get('purchase_orders', row.purchase_order_id);
          if (!order || String(order.warehouse_id) !== String(row.warehouse_id) || String(order.city_id) !== String(row.city_id)) location = null;
          else location = same_scope(location, at('purchase_orders', row.purchase_order_id));
        }
        if (name === 'inventory_batches' || name === 'stock_movements') {
          const zone = get('storage_zones', row.storage_zone_id);
          if (!zone || String(zone.warehouse_id) !== String(row.warehouse_id)) location = null;
          else location = same_scope(location, at('storage_zones', row.storage_zone_id));
        }
        if (name === 'inventory_batches') {
          const receipt = get('stock_receipts', row.stock_receipt_id);
          if (!receipt || String(receipt.warehouse_id) !== String(row.warehouse_id) || String(receipt.purchase_order_id) !== String(row.purchase_order_id)) location = null;
          else location = same_scope(location, at('stock_receipts', row.stock_receipt_id));
        }
        if (name === 'stock_movements') {
          const batch = get('inventory_batches', row.batch_id);
          if (!batch || String(batch.warehouse_id) !== String(row.warehouse_id) || String(batch.storage_zone_id) !== String(row.storage_zone_id) ||
              (row.reference_type === 'stock_receipt' && String(batch.stock_receipt_id) !== String(row.reference_id))) location = null;
          else location = same_scope(location, at('inventory_batches', row.batch_id));
        }
        assign(name, row, location, 'Unmapped or inconsistent authoritative parent');
        if (!location && (row.region_id || (row.city_id && at('cities', row.city_id)) ||
            (row.warehouse_id && at('warehouses', row.warehouse_id)))) conflicts.push({
          collection: name, id: String(row._id), reason: 'Mapped location has an inconsistent operational relationship',
        });
      }
    }

    const audit_targets = { city: 'cities', warehouse: 'warehouses', storage_zone: 'storage_zones',
      purchase_order: 'purchase_orders', stock_receipt: 'stock_receipts', inventory_batch: 'inventory_batches' };
    for (const row of records.activity_logs.values()) {
      if (row.region_id) continue;
      let scope = at(audit_targets[row.target_type], row.target_id);
      if (row.target_type === 'product_price') scope = at('cities', row.after?.city_id);
      if (scope) {
        const prior_city = row.before?.city_id;
        const prior_warehouse = row.before?.warehouse_id;
        if ((prior_city && !same_scope(scope, at('cities', prior_city))) ||
            (prior_warehouse && !same_scope(scope, at('warehouses', prior_warehouse)))) scope = null;
      }
      assign('activity_logs', row, scope, 'Historical scope unavailable or system-wide');
    }

    const summary = {
      database: db.databaseName, counts: Object.fromEntries(collections.map(name => [name, records[name].size])),
      countries: [...records.countries.values()].map(({ _id, name_en, country_code }) => ({ _id, name_en, country_code })),
      regions: [...records.regions.values()].map(({ _id, name_en, country_id }) => ({ _id, name_en, country_id })),
      cities: [...records.cities.values()].map(({ _id, name_en, code }) => ({ _id, name_en, code, region_id: at('cities', _id)?.region_id })),
      administrators: [...records.admins.values()], proposed_changes: changes,
      planned_records: pending.map(({ collection, id, values }) => ({ collection, id, ...values })),
      unresolved, conflicts,
    };
    return { pending, conflicts, summary };
  }

  if (!apply) {
    const preview = await plan();
    console.log(JSON.stringify(preview.summary, null, 2));
  } else {
    const summary = await session.withTransaction(async () => {
      const { pending, conflicts, summary } = await plan();
      if (conflicts.length) throw new Error('Review and resolve conflicting records before applying the manifest.');
      for (const { collection, row, id, values } of pending) {
        if (!(id instanceof oid)) throw new Error('Unexpected record identifier');
        const filter = { _id: id, country_id: row.country_id ?? null, region_id: row.region_id ?? null };
        const update = { $set: values };
        if (collection === 'admins') update.$inc = { auth_version: 1 };
        const result = await db.collection(collection).updateOne(filter, update, { session });
        if (!result.matchedCount) throw new Error('A mapping changed during the migration');
      }
      return summary;
    });
    console.log(JSON.stringify({ database: summary.database, applied: summary.proposed_changes, unresolved: summary.unresolved.length }, null, 2));
  }
} finally {
  await session.endSession();
  await mongoose.disconnect();
}
