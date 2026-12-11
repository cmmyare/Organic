import mongoose from 'mongoose';
import { get_config } from '../../shared/config/env.js';
import { PurchaseOrder } from '../../shared/models/purchase_order.js';

const apply = process.argv.includes('--apply');
await mongoose.connect(get_config().MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
try {
  const counters = mongoose.connection.db.collection('counters');
  const counter_id = { _id: 'purchase_order' };
  const counter = await counters.findOne(counter_id);
  let sequence = counter?.sequence ?? 0;
  const legacy_orders = [];
  const other_orders = [];
  for await (const order of PurchaseOrder.collection.find({}, { projection: { unique_id: 1, purchase_order_number: 1 } }).sort({ created_at: 1, _id: 1 })) {
    if (typeof order.unique_id === 'string' && /^PU-[1-9][0-9]*$/.test(order.unique_id)) {
      sequence = Math.max(sequence, Number(order.unique_id.slice(3)));
      continue;
    }
    if (order.unique_id === order._id.toString().toUpperCase() && order.purchase_order_number === 'PO-' + order.unique_id) {
      legacy_orders.push(order);
    } else other_orders.push(order);
  }
  if (!Number.isSafeInteger(sequence + legacy_orders.length) || sequence < 0) throw new Error('Invalid purchase order sequence');
  const changes = [];
  for (const order of legacy_orders) {
    sequence += 1;
    changes.push({ id: order._id, previous_id: order.unique_id, proposed_id: 'PU-' + sequence });
  }
  console.log('Purchase database:', mongoose.connection.name);
  console.log('Legacy orders:', changes.length, 'Other ID formats:', other_orders.length, 'Proposed counter:', sequence);
  if (changes.length) console.table(changes);
  if (other_orders.length) console.table(other_orders);
  if (!apply) {
    console.log('Read-only preview. Pause purchase writes before applying the reviewed migration.');
  } else {
    if (other_orders.length) throw new Error('Review the unrecognized purchase IDs before applying the migration');
    await PurchaseOrder.createIndexes();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await counters.findOne(counter_id, { session });
        if (current?.sequence !== counter?.sequence) throw new Error('Purchase counter changed. Preview the migration again');
        await counters.updateOne(counter_id, { $max: { sequence } }, { upsert: true, session });
        for (const change of changes) {
          const result = await PurchaseOrder.collection.updateOne({ _id: change.id, unique_id: change.previous_id },
            { $set: { unique_id: change.proposed_id } }, { session });
          if (!result.modifiedCount) throw new Error('A purchase ID changed. Preview the migration again');
        }
      });
    } finally {
      await session.endSession();
    }
    console.log('Purchase ID migration applied.');
  }
} finally {
  await mongoose.disconnect();
}
