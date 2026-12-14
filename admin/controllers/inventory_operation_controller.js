import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { ActivityLog } from '../../shared/models/activity_log.js';
import { City } from '../../shared/models/city.js';
import { InventoryBatch } from '../../shared/models/inventory_batch.js';
import { InventoryOperation } from '../../shared/models/inventory_operation.js';
import { StockMovement } from '../../shared/models/stock_movement.js';
import { StorageZone } from '../../shared/models/storage_zone.js';
import { Unit } from '../../shared/models/unit.js';
import { Warehouse } from '../../shared/models/warehouse.js';
import { inventory_balances, proportional_inventory_cost } from '../../shared/services/inventory.js';
import { parse_scaled_decimal } from '../../shared/services/procurement.js';
import { business_time_to_utc, utc_to_business_input } from '../../shared/utils/business_time.js';
import { regional_fields } from '../../shared/utils/regional_scope.js';

export const inventory_actions = [
  { title: 'Stock Adjustment', list: '/stock_adjustment_list', form: '/adjust_stock', save: '/confirm_stock_adjustment', details: '/stock_adjustment_details', counter: 'stock_adjustment', prefix: 'ADJ' },
  { title: 'Register Wastage', list: '/wastage_list', form: '/register_wastage', save: '/confirm_wastage', details: '/wastage_details', counter: 'wastage', prefix: 'WST' },
  { title: 'Inspect Quality Hold', list: '/quality_hold_list', form: '/inspect_quality_hold', save: '/confirm_quality_inspection', details: '/quality_inspection_details', counter: 'quality_inspection', prefix: 'QIN' },
  { title: 'Transfer Stock', list: '/storage_transfer_list', form: '/transfer_stock', save: '/confirm_storage_transfer', details: '/storage_transfer_details', counter: 'storage_transfer', prefix: 'TRF' },
];

function destination_filter(batch, operation_type) {
  const storage_type_ids = [];
  for (const type of batch.city.storage_types ?? []) {
    if (type.is_active === true) storage_type_ids.push(type._id);
  }
  const filter = { warehouse_id: batch.warehouse_id, is_active: true, storage_type_id: { $in: storage_type_ids }, ...regional_fields(batch) };
  if (operation_type === 3) filter._id = { $ne: batch.storage_zone_id };
  return filter;
}

export async function inventory_operation_form(req, res) {
  const operation_type = inventory_actions.findIndex((action) => action.form === req.route.path);
  const action = inventory_actions[operation_type];
  const id = req.body?.id;
  let batch;
  if (mongoose.isObjectIdOrHexString(id)) {
    [batch] = await InventoryBatch.aggregate([{ $match: { _id: new mongoose.Types.ObjectId(id) } }, ...inventory_balances(new Date())]);
  }
  if (!(batch?.city && batch.warehouse && batch.zone)) {
    return res.status(404).render('pages/error', { title: 'Not found', status: 404, message: 'Inventory batch not found.' });
  }
  const unit = await Unit.findById(batch.selling_unit_id).select('unit_type').lean();
  const unreserved = batch.quantity_on_hand_base - batch.reserved_quantity_base;
  let blocked = batch.status === 2;
  if (operation_type !== 0 && (batch.status !== 0 || unreserved < 1)) blocked = true;
  const uninspected = batch.quantity_on_hand_base - (batch.rejected_quantity_base ?? 0);
  if (operation_type === 2 && (batch.quality_status !== 1 || uninspected < 1)) blocked = true;
  if (blocked || !unit) {
    return res.status(409).render('pages/error', { title: 'Batch unavailable', status: 409, message: 'This batch cannot be used for the selected action.' });
  }
  let input_factor = batch.selling_conversion_factor;
  let input_unit = batch.selling_unit_code;
  if (unit.unit_type === 'WEIGHT') {
    input_factor = 1;
    input_unit = 'g';
  }
  let reasons = [];
  let require_notes = operation_type === 2;
  if (operation_type === 0) {
    reasons = batch.city.adjustment_reasons ?? [];
    require_notes = batch.city.require_adjustment_notes === true;
  }
  if (operation_type === 1) {
    reasons = batch.city.wastage_reasons ?? [];
    require_notes = batch.city.require_wastage_notes === true;
  }
  let zones = [];
  if (operation_type >= 2 && batch.city.is_active && batch.warehouse.is_active) {
    zones = await StorageZone.find(destination_filter(batch, operation_type)).select('name code').sort('name').lean();
  }
  return res.render('inventory/operation_form', { title: action.title, active_url: action.list, action, operation_type,
    batch, input_factor, input_unit, unreserved, uninspected, reasons: reasons.filter((reason) => reason.is_active === true), zones,
    require_notes, today: utc_to_business_input(new Date(), batch.city.timezone).slice(0, 10), idempotency_key: randomUUID() });
}

export async function confirm_inventory_operation(req, res) {
  const operation_type = inventory_actions.findIndex((action) => action.save === req.route.path);
  const action = inventory_actions[operation_type];
  const body = req.body ?? {};
  const { id, idempotency_key, revision, reason_id, destination_zone_id } = body;
  if (!mongoose.isObjectIdOrHexString(id) || !Number.isSafeInteger(revision) || revision < 0 ||
      typeof idempotency_key !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(idempotency_key) ||
      typeof body.notes !== 'string' || body.notes.length > 1000) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the form or reopen the batch to continue.' } });
  }
  const notes = body.notes.trim();
  const submitted = {};
  for (const field of ['quantity', 'approved_quantity', 'rejected_quantity', 'added_value', 'valuation_basis', 'disposal_date']) {
    if (body[field] === undefined) continue;
    if (!(typeof body[field] === 'string' && body[field].length <= 500)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Check the quantities, date and valuation entries.' } });
    }
    submitted[field] = body[field].trim();
  }
  if ((operation_type <= 1 && !mongoose.isObjectIdOrHexString(reason_id)) ||
      (operation_type === 3 && !mongoose.isObjectIdOrHexString(destination_zone_id)) ||
      (operation_type === 2 && destination_zone_id && !mongoose.isObjectIdOrHexString(destination_zone_id))) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose a valid reason or destination.' } });
  }
  const request_hash = createHash('sha256').update(JSON.stringify([operation_type, revision, notes, reason_id, destination_zone_id, submitted])).digest('hex');
  const counters = mongoose.connection.db.collection('counters');
  await counters.updateOne({ _id: action.counter }, { $setOnInsert: { sequence: 0 } }, { upsert: true });
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const previous = await InventoryOperation.findOne({ batch_id: id, idempotency_key }).select('unique_id performed_by +request_hash').session(session).lean();
      if (previous) {
        if (previous.request_hash !== request_hash || !previous.performed_by.equals(req.admin._id)) {
          return { status: 409, code: 'KEY_REUSED', message: 'This submission key was already used. Reopen the batch to continue.' };
        }
        return { status: 200, id: previous._id, unique_id: previous.unique_id };
      }
      const now = new Date();
      const [batch] = await InventoryBatch.aggregate([{ $match: { _id: new mongoose.Types.ObjectId(id) } }, ...inventory_balances(now)]).session(session);
      if (!(batch?.country_id && batch.region_id && batch.city && batch.warehouse && batch.zone &&
          batch.warehouse.city_id?.equals(batch.city_id) && batch.zone.warehouse_id?.equals(batch.warehouse_id))) {
        return { status: 404, code: 'NOT_FOUND', message: 'Inventory batch not found.' };
      }
      const conflict = { status: 409, code: 'BATCH_CHANGED', message: 'This batch changed or is unavailable. Reopen the batch before submitting.' };
      if (revision !== (batch.revision ?? 0) || batch.status === 2 || (operation_type !== 0 && batch.status !== 0)) return conflict;
      const unit = await Unit.findById(batch.selling_unit_id).select('unit_type').session(session).lean();
      if (!unit) return { message: 'The batch selling unit is unavailable.' };
      let factor = batch.selling_conversion_factor;
      if (unit.unit_type === 'WEIGHT') factor = 1;
      const quantities = {};
      let input_fields = ['quantity'];
      if (operation_type === 2) input_fields = ['approved_quantity', 'rejected_quantity'];
      for (const field of input_fields) {
        if (!/^\d{1,16}$/.test(submitted[field] ?? '')) return { message: 'Enter whole quantities in the stated unit.' };
        quantities[field] = parse_scaled_decimal(submitted[field], factor);
        if (quantities[field] === null) return { message: 'The quantity is outside the supported range.' };
      }
      const location = regional_fields(batch);
      const on_hand = batch.quantity_on_hand_base;
      const reserved = batch.reserved_quantity_base;
      const unreserved = on_hand - reserved;
      const cost = batch.remaining_cost_cents;
      let rejected = batch.rejected_quantity_base ?? 0;
      let change = -quantities.quantity;
      let cost_change = 0;
      let moved = 0;
      let moved_rejected = 0;
      const operation = {
        ...location, operation_type, batch_id: batch._id, batch_code: batch.unique_id, city_id: batch.city_id, warehouse_id: batch.warehouse_id,
        storage_zone_id: batch.storage_zone_id, product_id: batch.product_id, product_name: batch.product_name, sku: batch.sku,
        currency: batch.currency, selling_unit_code: batch.selling_unit_code, selling_conversion_factor: batch.selling_conversion_factor,
        quantity_before_base: on_hand, reserved_quantity_base: reserved, cost_before_cents: cost,
        performed_by: req.admin._id, performed_by_name: req.admin.name, notes, idempotency_key, request_hash,
      };
      if (operation_type <= 1) {
        let reasons = batch.city.adjustment_reasons ?? [];
        let require_notes = batch.city.require_adjustment_notes;
        if (operation_type === 1) {
          reasons = batch.city.wastage_reasons ?? [];
          require_notes = batch.city.require_wastage_notes;
        }
        const reason = reasons.find((item) => item._id.equals(reason_id) && item.is_active === true);
        if (!reason) return { message: 'Choose an active reason configured for this batch’s city.' };
        if (require_notes && !notes) return { message: 'City Inventory Settings require notes for this action.' };
        operation.reason_id = reason._id;
        operation.reason_name = reason.name;
      }
      if (operation_type === 0) {
        change = quantities.quantity - on_hand;
        if (quantities.quantity < rejected) return { message: 'Dispose of rejected stock through Wastage before reducing its recorded quantity.' };
        if (change > 0) {
          cost_change = parse_scaled_decimal(submitted.added_value, 100);
          if (cost_change === null || !submitted.valuation_basis) return { message: 'Enter the added acquisition value and explain its valuation basis.' };
          operation.valuation_basis = submitted.valuation_basis;
        }
      }
      if (operation_type === 1) {
        const date = submitted.disposal_date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || date > utc_to_business_input(now, batch.city.timezone).slice(0, 10)) {
          return { message: 'Enter a disposal date no later than today in the batch’s city.' };
        }
        operation.disposal_at = business_time_to_utc(date, batch.city.timezone);
        if (!operation.disposal_at) return { message: 'Enter a valid disposal date.' };
        rejected = Math.max(0, rejected + change);
      }
      if (operation_type === 2) {
        moved = quantities.approved_quantity;
        const rejected_now = quantities.rejected_quantity;
        const inspected = moved + rejected_now;
        if (batch.quality_status !== 1 || !notes || inspected < 1 || inspected > Math.min(on_hand - rejected, unreserved)) {
          return { message: 'Enter inspection notes and a positive quantity within the uninspected, unreserved stock.' };
        }
        if (moved > 0 && batch.expiry_state === 2) return { message: 'Expired stock cannot be released from quality hold.' };
        rejected += rejected_now;
        change = -moved;
        operation.approved_quantity_base = moved;
        operation.rejected_quantity_base = rejected_now;
        operation.uninspected_quantity_base = on_hand - moved - rejected;
      }
      if (operation_type === 3) {
        moved = quantities.quantity;
        if (moved < 1) return { message: 'Enter a positive transfer quantity.' };
        moved_rejected = Math.max(0, moved - Math.max(0, unreserved - rejected));
        rejected -= moved_rejected;
      }
      if ((operation_type !== 2 && change === 0) || -change > unreserved) {
        return { message: 'The quantity must change stock without reducing it below the reserved quantity.' };
      }
      if (change < 0) cost_change = -proportional_inventory_cost(-change, on_hand, cost);
      const after = on_hand + change;
      const cost_after = cost + cost_change;
      if (!Number.isSafeInteger(cost_after) || cost_after < 0) return { message: 'The resulting acquisition value is outside the supported range.' };

      let destination;
      if (moved > 0) {
        if (!mongoose.isObjectIdOrHexString(destination_zone_id) || !batch.city.is_active || !batch.warehouse.is_active) {
          return { message: 'Choose an active destination in the batch’s warehouse.' };
        }
        const filter = destination_filter(batch, operation_type);
        destination = await StorageZone.findOneAndUpdate({ ...filter, $and: [{ _id: destination_zone_id }] }, { $inc: { __v: 1 } },
          { session, timestamps: false }).select('_id').lean();
        if (!destination) return { message: 'Choose an active destination with an enabled storage type in the same warehouse.' };
        await Warehouse.updateOne({ _id: batch.warehouse_id, city_id: batch.city_id, ...location }, { $inc: { __v: 1 } }, { session, timestamps: false });
      }
      // Serialize validation of reason and storage configuration with city edits.
      if (operation_type <= 1 || destination) {
        await City.updateOne({ _id: batch.city_id, ...location }, { $inc: { __v: 1 } }, { session, timestamps: false });
      }

      const counter = await counters.findOneAndUpdate({ _id: action.counter }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
      operation.unique_id = action.prefix + '-' + counter.sequence;
      operation._id = new mongoose.Types.ObjectId();
      operation.quantity_change_base = change;
      operation.quantity_after_base = after;
      operation.cost_change_cents = cost_change;
      operation.cost_after_cents = cost_after;
      const batch_changes = { quantity_on_hand_base: after, remaining_cost_cents: cost_after, rejected_quantity_base: rejected, currency: batch.currency, status: 0 };
      if (!after) batch_changes.status = 1;
      if (destination) {
        operation.destination_zone_id = destination._id;
        if (operation_type === 3 && after === 0) {
          operation.destination_batch_id = batch._id;
          operation.destination_batch_code = batch.unique_id;
          batch_changes.quantity_on_hand_base = on_hand;
          batch_changes.remaining_cost_cents = cost;
          batch_changes.rejected_quantity_base = moved_rejected;
          batch_changes.status = 0;
          batch_changes.storage_zone_id = destination._id;
        } else {
          const number = await counters.findOneAndUpdate({ _id: 'inventory_batch' }, { $inc: { sequence: 1 } }, { session, returnDocument: 'after' });
          if (!number) throw new Error('Inventory batch counter is missing. Initialize it before creating segments.');
          let quality_status = batch.quality_status;
          if (operation_type === 2) quality_status = 0;
          const [segment] = await InventoryBatch.create([{
            ...location, unique_id: 'BCH-' + number.sequence, source_batch_id: batch._id, source_operation_id: operation._id,
            product_id: batch.product_id, product_name: batch.product_name, sku: batch.sku, supplier_id: batch.supplier_id,
            purchase_order_id: batch.purchase_order_id, purchase_order_item_id: batch.purchase_order_item_id,
            stock_receipt_id: batch.stock_receipt_id, stock_receipt_item_id: batch.stock_receipt_item_id,
            city_id: batch.city_id, warehouse_id: batch.warehouse_id, storage_zone_id: destination._id,
            selling_unit_id: batch.selling_unit_id, selling_unit_code: batch.selling_unit_code, selling_conversion_factor: batch.selling_conversion_factor,
            initial_quantity_base: moved, quantity_on_hand_base: moved, rejected_quantity_base: moved_rejected,
            total_cost_cents: -cost_change, remaining_cost_cents: -cost_change, currency: batch.currency,
            received_at: batch.received_at, harvest_date: batch.harvest_date, expiry_date: batch.expiry_date, expires_at: batch.expires_at,
            quality_status, created_by: req.admin._id,
          }], { session });
          operation.destination_batch_id = segment._id;
          operation.destination_batch_code = segment.unique_id;
        }
      }
      let revision_filter = revision;
      if (revision === 0) revision_filter = { $in: [0, null] };
      const updated = await InventoryBatch.updateOne({ _id: batch._id, revision: revision_filter, ...location },
        { $set: batch_changes, $inc: { revision: 1 } }, { session, runValidators: true });
      if (!updated.modifiedCount) throw new Error('The inventory batch revision changed during confirmation.');
      await InventoryOperation.create([operation], { session });

      const movement = { ...location, city_id: batch.city_id, warehouse_id: batch.warehouse_id, product_id: batch.product_id,
        reference_type: 'inventory_operation', reference_id: operation._id, currency: batch.currency, performed_by: req.admin._id, notes };
      let movement_type = 3;
      if (operation_type === 0 && change > 0) movement_type = 1;
      if (operation_type === 0 && change < 0) movement_type = 2;
      if (operation_type === 2) movement_type = 7;
      if (operation_type === 3) movement_type = 5;
      const movements = [];
      if (change !== 0) movements.push({ ...movement, unique_id: 'MV-' + operation.unique_id + '-1', batch_id: batch._id,
        storage_zone_id: batch.storage_zone_id, movement_type, quantity_before_base: on_hand, quantity_base: Math.abs(change),
        quantity_after_base: after, cost_change_cents: cost_change });
      if (destination) movements.push({ ...movement, unique_id: 'MV-' + operation.unique_id + '-2', batch_id: operation.destination_batch_id,
        storage_zone_id: destination._id, movement_type: movement_type - 1, quantity_before_base: 0, quantity_base: moved,
        quantity_after_base: moved, cost_change_cents: -cost_change });
      if (movements.length) await StockMovement.insertMany(movements, { session });
      await ActivityLog.create([{ ...location, admin_id: req.admin._id, admin_name: req.admin.name, action: action.counter + '_confirmed',
        target_type: 'inventory_operation', target_id: operation._id, request_id: req.id,
        before: { quantity_on_hand_base: on_hand, remaining_cost_cents: cost, storage_zone_id: batch.storage_zone_id },
        after: { unique_id: operation.unique_id, batch_id: batch._id, quantity_on_hand_base: batch_changes.quantity_on_hand_base,
          remaining_cost_cents: batch_changes.remaining_cost_cents, destination_batch_id: operation.destination_batch_id,
          approved_quantity_base: operation.approved_quantity_base, rejected_quantity_base: operation.rejected_quantity_base },
      }], { session });
      return { status: 201, id: operation._id, unique_id: operation.unique_id };
    });
  } finally {
    await session.endSession();
  }
  if (result.message) return res.status(result.status ?? 400).json({ success: false, error: { code: result.code ?? 'VALIDATION_ERROR', message: result.message } });
  return res.status(result.status).json({ success: true, data: { id: result.id, unique_id: result.unique_id } });
}
