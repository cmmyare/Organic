import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { City } from '../models/city.js';
import { Customer } from '../models/customer.js';
import { CustomerAddress } from '../models/customer_address.js';
import { DeliveryRoute } from '../models/delivery_route.js';
import { InventoryBatch } from '../models/inventory_batch.js';
import { Product } from '../models/product.js';
import { StockMovement } from '../models/stock_movement.js';
import { StorageZone } from '../models/storage_zone.js';
import { Warehouse } from '../models/warehouse.js';
import { regional_fields } from '../utils/regional_scope.js';
import { select_fefo_batches } from './inventory.js';
import { calculate_line_total_cents, get_current_prices } from './pricing.js';
import { parse_scaled_decimal } from './procurement.js';

export const max_order_items = 50;

// `fields` holds invalid input and always blocks. `issues` may stay on a draft but block confirmation.
export async function quote_customer_order({ customer_id, customer_address_id, warehouse_id, items }, { now = new Date(), session = null } = {}) {
  let customer = null;
  if (mongoose.isObjectIdOrHexString(customer_id)) customer = await Customer.findById(customer_id).session(session).lean();
  if (!customer) return { fields: { customer_id: 'Choose a customer.' } };
  if (!customer.is_active) return { fields: { customer_id: 'This customer is inactive.' } };
  const location = regional_fields(customer);
  const city = await City.findOne({ _id: customer.city_id, ...location }).select('name_en currency is_active customer_types').session(session).lean();
  if (!city?.is_active) return { fields: { customer_id: 'The customer’s city is not active.' } };
  if (!Array.isArray(items) || items.length > max_order_items) return { fields: { items: `Add up to ${max_order_items} products.` } };

  const fields = {};
  const issues = [];
  const customer_type = (city.customer_types ?? []).find((type) => type._id.equals(customer.customer_type_id));
  const values = {
    ...location, city_id: city._id, city_name: city.name_en, currency: city.currency, customer_id: customer._id,
    customer_snapshot: {
      unique_id: customer.unique_id, name: `${customer.first_name} ${customer.last_name}`, business_name: customer.business_details?.business_name ?? null,
      phone: customer.phone, normalized_phone: customer.normalized_phone, customer_type_id: customer.customer_type_id,
      customer_type_name: customer_type?.name ?? null, account_classification: customer.account_classification,
    },
    customer_address_id: null, address_snapshot: null, delivery_route_id: null, route_snapshot: null, delivery_zone_id: null, zone_snapshot: null, warehouse_id: null, warehouse_name: null,
    items: [], subtotal_cents: 0, delivery_fee_cents: null, is_free_delivery: false, total_amount_cents: null,
  };

  let source_district = null;
  let destination_district = null;
  if (customer_address_id) {
    let address = null;
    if (mongoose.isObjectIdOrHexString(customer_address_id)) {
      address = await CustomerAddress.findOne({ _id: customer_address_id, customer_id: customer._id, city_id: city._id, is_active: true }).populate('district_id', 'name').session(session).lean();
    }
    if (!address) fields.customer_address_id = 'Choose an active address of this customer.';
    else {
      destination_district = address.district_id;
      values.customer_address_id = address._id;
      values.address_snapshot = {
        unique_id: address.unique_id, address_name: address.address_name, address: address.address, landmark: address.landmark,
        district_id: destination_district?._id ?? null, district_name: destination_district?.name ?? null, location: address.location ?? null,
        contact_name: address.contact_name, contact_phone: address.contact_phone, delivery_instructions: address.delivery_instructions,
      };
      if (!destination_district) issues.push({ code: 'ADDRESS_DISTRICT_REQUIRED', message: 'This address has no district. Edit the address and choose its district.' });
    }
  } else issues.push({ code: 'ADDRESS_REQUIRED', message: 'Choose a delivery address.' });

  const warehouse_filter = { city_id: city._id, is_active: true, ...location };
  let warehouse = null;
  if (warehouse_id) {
    if (mongoose.isObjectIdOrHexString(warehouse_id)) {
      warehouse = await Warehouse.findOne({ ...warehouse_filter, _id: warehouse_id }).select('name district_id').populate('district_id', 'name').session(session).lean();
    }
    if (!warehouse) fields.warehouse_id = 'Choose an active warehouse in the customer’s city.';
    else if (!warehouse.district_id) issues.push({ code: 'WAREHOUSE_DISTRICT_REQUIRED', message: `${warehouse.name} has no district. Choose its district in Edit Warehouse.` });
  } else {
    const eligible = await Warehouse.find({ ...warehouse_filter, district_id: { $ne: null } }).select('name district_id').populate('district_id', 'name').limit(2).session(session).lean();
    if (eligible.length === 1) warehouse = eligible[0];
    else if (eligible.length) issues.push({ code: 'WAREHOUSE_REQUIRED', message: 'Choose a warehouse.' });
    else issues.push({ code: 'WAREHOUSE_REQUIRED', message: 'This city has no active warehouse with a district.' });
  }
  if (warehouse) {
    source_district = warehouse.district_id;
    values.warehouse_id = warehouse._id;
    values.warehouse_name = warehouse.name;
  }

  let route = null;
  if (source_district && destination_district) {
    route = await DeliveryRoute.findOne({ city_id: city._id, source_district_id: source_district._id, destination_district_id: destination_district._id, is_active: true }).session(session).lean();
    if (!route) issues.push({ code: 'DELIVERY_UNAVAILABLE', message: `Delivery unavailable: there is no active route from ${source_district.name} to ${destination_district.name}.` });
    else if (route.currency !== city.currency) {
      issues.push({ code: 'CURRENCY_MISMATCH', message: 'The delivery route currency does not match the city currency. Save the route again.' });
      route = null;
    }
  }
  if (route) {
    values.delivery_route_id = route._id;
    values.route_snapshot = {
      source_district_id: source_district._id, source_district_name: source_district.name,
      destination_district_id: destination_district._id, destination_district_name: destination_district.name, delivery_fee_cents: route.delivery_fee_cents,
    };
    values.delivery_fee_cents = route.delivery_fee_cents;
  }

  const product_ids = [];
  for (const [index, item] of items.entries()) {
    if (!mongoose.isObjectIdOrHexString(item?.product_id)) fields[`items.${index}`] = 'Choose a product.';
    else if (product_ids.includes(String(item.product_id).toLowerCase())) fields[`items.${index}`] = 'This product is already in the order. Change its quantity instead.';
    else product_ids.push(String(item.product_id).toLowerCase());
  }
  if (Object.keys(fields).length) return { fields };
  if (!items.length) issues.push({ code: 'ITEMS_REQUIRED', message: 'Add at least one product.' });

  const products = new Map();
  for (const product of await Product.find({ _id: { $in: product_ids } }).select('name_en sku selling_unit_id minimum_qty_base increment_qty_base allow_one_time_order allow_business_order is_active')
    .populate('selling_unit_id', 'code unit_type allow_decimal conversion_factor').session(session).lean()) {
    products.set(String(product._id), product);
  }
  const prices = await get_current_prices(product_ids, now, city._id, session);
  const batches = new Map(product_ids.map((id) => [id, []]));
  if (values.warehouse_id && product_ids.length) {
    for (const batch of await select_fefo_batches({ product_id: product_ids, city_id: city._id, warehouse_id: values.warehouse_id, now, session })) {
      batches.get(String(batch.product_id)).push(batch);
    }
  }
  const available = [];
  for (const [index, item] of items.entries()) {
    const product = products.get(product_ids[index]);
    const unit = product?.selling_unit_id;
    if (!product?.is_active || !unit || product.allow_one_time_order === false ||
        (customer.account_classification === 'BUSINESS' && product.allow_business_order === false)) {
      fields[`items.${index}`] = 'This product is not available for this order.';
      continue;
    }
    // Saved drafts pass whole base units. Form input is converted from the selling unit once.
    let quantity_base = item.quantity_base;
    if (quantity_base === undefined) {
      const text = String(item.quantity ?? '').trim();
      if (/^\d+$/.test(text) || (unit.unit_type === 'WEIGHT' && unit.allow_decimal === true)) quantity_base = parse_scaled_decimal(text, unit.conversion_factor, 9);
    }
    if (!Number.isSafeInteger(quantity_base) || quantity_base < 1) {
      fields[`items.${index}`] = `Enter a valid quantity in ${unit.code}.`;
      continue;
    }
    if (quantity_base < product.minimum_qty_base || (quantity_base - product.minimum_qty_base) % product.increment_qty_base !== 0) {
      fields[`items.${index}`] = `The minimum is ${product.minimum_qty_base / unit.conversion_factor} ${unit.code}, in steps of ${product.increment_qty_base / unit.conversion_factor} ${unit.code}.`;
      continue;
    }
    const price = prices[product_ids[index]]?.RETAIL;
    const row = {
      product_id: product._id, product_name: product.name_en, sku: product.sku, selling_unit_id: unit._id, selling_unit_code: unit.code,
      selling_conversion_factor: unit.conversion_factor, quantity_base, price_type: 'RETAIL', product_price_id: null, unit_price_cents: null, line_total_cents: null,
    };
    if (!price || price.currency !== city.currency) {
      issues.push({ code: 'PRICE_NOT_SET', index, message: `${product.name_en} has no current ${city.currency} price in ${city.name_en}.` });
      values.subtotal_cents = null;
    } else {
      row.product_price_id = price._id;
      row.unit_price_cents = price.amount_cents;
      try {
        row.line_total_cents = calculate_line_total_cents(quantity_base, price.amount_cents, unit.conversion_factor);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        fields[`items.${index}`] = 'This quantity is too large.';
        continue;
      }
      if (values.subtotal_cents !== null) values.subtotal_cents += row.line_total_cents;
    }
    let available_base = 0;
    for (const batch of batches.get(product_ids[index])) available_base += batch.available;
    available.push(available_base);
    if (values.warehouse_id && available_base < quantity_base) {
      issues.push({ code: 'INSUFFICIENT_STOCK', index, message: `${product.name_en}: only ${available_base / unit.conversion_factor} ${unit.code} available in ${values.warehouse_name}.` });
    }
    values.items.push(row);
  }
  if (values.subtotal_cents !== null && !Number.isSafeInteger(values.subtotal_cents)) fields.items = 'The order total is too large.';
  if (Object.keys(fields).length) return { fields };

  if (route && items.length && values.subtotal_cents !== null) {
    values.total_amount_cents = values.subtotal_cents + route.delivery_fee_cents;
    if (!Number.isSafeInteger(values.total_amount_cents)) return { fields: { items: 'The order total is too large.' } };
  }
  const quote_hash = createHash('sha256').update(JSON.stringify(values)).digest('hex');
  return { values, issues, available, products, batches, quote_hash };
}

// Call inside the confirmation transaction with the batches read by the same quote.
export async function reserve_order_stock({ order, items, batches, admin_id, session }) {
  const reserved_items = [];
  const movements = [];
  for (const item of items) {
    const allocations = [];
    let remaining = item.quantity_base;
    for (const batch of batches.get(String(item.product_id)) ?? []) {
      if (!remaining) break;
      const quantity_base = Math.min(remaining, batch.available);
      let revision = batch.revision;
      if (!revision) revision = { $in: [0, null] };
      const before = await InventoryBatch.findOneAndUpdate({
        _id: batch._id, status: 0, quality_status: 0, revision,
        $expr: { $gte: [{ $subtract: ['$quantity_on_hand_base', '$reserved_quantity_base'] }, quantity_base] },
      }, { $inc: { reserved_quantity_base: quantity_base, revision: 1 } }, { session, returnDocument: 'before' }).lean();
      if (!before) throw new Error(`Batch ${batch.unique_id} changed while reserving ${order.unique_id}.`);
      remaining -= quantity_base;
      allocations.push({ batch_id: before._id, batch_code: before.unique_id, warehouse_id: before.warehouse_id, storage_zone_id: before.storage_zone_id,
        quantity_base, expiry_date: before.expiry_date });
      movements.push(reservation_movement({ order, batch: before, quantity_base, change: quantity_base, number: movements.length + 1, admin_id }));
    }
    if (remaining) throw new Error(`Incomplete reservation for ${order.unique_id}.`);
    reserved_items.push({ ...item, allocations });
  }
  await StorageZone.updateMany({ _id: { $in: movements.map((movement) => movement.storage_zone_id) } }, { $inc: { __v: 1 } }, { session, timestamps: false });
  await StockMovement.insertMany(movements, { session });
  return reserved_items;
}

export async function release_order_stock({ order, admin_id, notes, session }) {
  const allocations = order.items.flatMap((item) => item.allocations);
  const movements = [];
  for (const row of allocations) {
    const before = await InventoryBatch.findOneAndUpdate({ _id: row.batch_id, reserved_quantity_base: { $gte: row.quantity_base } },
      { $inc: { reserved_quantity_base: -row.quantity_base, revision: 1 } }, { session, returnDocument: 'before' }).lean();
    if (!before) throw new Error(`Reservation mismatch for ${order.unique_id} in batch ${row.batch_code}`);
    movements.push(reservation_movement({ order, batch: before, quantity_base: row.quantity_base, change: -row.quantity_base,
      number: allocations.length + movements.length + 1, admin_id, notes }));
  }
  await StockMovement.insertMany(movements, { session });
  return allocations;
}

function reservation_movement({ order, batch, quantity_base, change, number, admin_id, notes }) {
  let movement_type = 8;
  if (change < 0) movement_type = 9;
  return {
    ...regional_fields(batch), unique_id: `MV-${order.unique_id}-${number}`, city_id: batch.city_id, warehouse_id: batch.warehouse_id,
    storage_zone_id: batch.storage_zone_id, product_id: batch.product_id, batch_id: batch._id, movement_type,
    reference_type: 'customer_order', reference_id: order._id, quantity_base, quantity_before_base: batch.quantity_on_hand_base,
    quantity_after_base: batch.quantity_on_hand_base, reserved_before_base: batch.reserved_quantity_base,
    reserved_after_base: batch.reserved_quantity_base + change, cost_change_cents: 0, currency: batch.currency, performed_by: admin_id, notes,
  };
}
