import mongoose from 'mongoose';
import { get_config } from '../../shared/config/env.js';
import { City } from '../../shared/models/city.js';
import { Customer } from '../../shared/models/customer.js';
import { CustomerAddress } from '../../shared/models/customer_address.js';
import { CustomerOrder } from '../../shared/models/customer_order.js';
import { Warehouse } from '../../shared/models/warehouse.js';

// Read-only. An administrator chooses every missing district, because the saved text is not proof of the location.
await mongoose.connect(get_config().MONGO_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
try {
  const cities = {};
  for (const city of await City.find().select('name_en').lean()) cities[city._id] = city.name_en;
  const [warehouses, addresses, drafts] = await Promise.all([
    Warehouse.find({ district_id: null }).select('code name city_id address is_active').sort('code').lean(),
    CustomerAddress.find({ district_id: null }).select('unique_id address_name city_id customer_id is_active').sort('created_at').lean(),
    CustomerOrder.find({ status: 0, delivery_route_id: null }).select('unique_id city_name warehouse_name address_snapshot.unique_id').sort('created_at').lean(),
  ]);
  const customers = {};
  for (const row of await Customer.find({ _id: { $in: addresses.map((address) => address.customer_id) } }).select('unique_id').lean()) customers[row._id] = row.unique_id;
  console.log(`Target database: ${mongoose.connection.db.databaseName}. Nothing is changed by this report.`);
  console.log(`Warehouses without a district: ${warehouses.length} (Inventory → Warehouses → Edit)`);
  console.table(warehouses.map((row) => ({ code: row.code, name: row.name, city: cities[row.city_id], address: row.address, active: row.is_active })));
  console.log(`Customer addresses without a district: ${addresses.length} (Customers → Manage Addresses → Edit)`);
  console.table(addresses.map((row) => ({ id: row.unique_id, customer: customers[row.customer_id], name: row.address_name, city: cities[row.city_id], active: row.is_active })));
  console.log(`Draft orders without a delivery route: ${drafts.length} (they are priced again when the draft is edited or confirmed)`);
  console.table(drafts.map((row) => ({ id: row.unique_id, city: row.city_name, warehouse: row.warehouse_name, address: row.address_snapshot?.unique_id })));
} finally {
  await mongoose.disconnect();
}
