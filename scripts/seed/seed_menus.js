import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const menu_groups = [
  {
    title: 'Settings',
    icon: 'gear',
    sort_order: 5,
    children: [
      { title: 'Cities', url: '/city_list', sort_order: 1 },
      { title: 'Districts', url: '/district_list', sort_order: 2 },
      { title: 'Add District', url: '/add_district', is_hidden: true, sort_order: 20 },
      { title: 'Edit District', url: '/edit_district', is_hidden: true, sort_order: 21 },
      { title: 'Add City', url: '/add_city', is_hidden: true, sort_order: 11 },
      { title: 'Edit City', url: '/edit_city', is_hidden: true, sort_order: 12 },
      { title: 'City Details', url: '/city_details', is_hidden: true, sort_order: 13 },
      { title: 'Countries', url: '/country_list', sort_order: 0 },
      { title: 'Regions', url: '/region_list', sort_order: 0 },
      ...[
        ['Add Country', '/add_country'], ['Edit Country', '/edit_country'], ['Country Details', '/country_details'],
        ['Add Region', '/add_region'], ['Edit Region', '/edit_region'], ['Region Details', '/region_details'],
      ].map(([title, url], index) => ({ title, url, is_hidden: true, sort_order: 14 + index })),
    ],
  },
  {
    title: 'Procurement',
    icon: 'box',
    sort_order: 15,
    children: [
      { title: 'Suppliers', url: '/supplier_list', sort_order: 1 },
      { title: 'Purchase Orders', url: '/purchase_order_list', sort_order: 2 },
      { title: 'Stock Receipts', url: '/stock_receipt_list', sort_order: 3 },
      ...[
        ['Add Supplier', '/add_supplier'], ['Edit Supplier', '/edit_supplier'],
        ['Supplier Details', '/supplier_details'], ['Supplier Purchase History', '/supplier_purchase_history'],
        ['Add Purchase Order', '/add_purchase_order'], ['Edit Purchase Order', '/edit_purchase_order'],
        ['Purchase Order Details', '/purchase_order_details'], ['Confirm Purchase', '/confirm_purchase_order'],
        ['Cancel Purchase', '/cancel_purchase_order'], ['Override Purchase Charges', '/override_purchase_charges'],
        ['Receive Stock', '/receive_stock'], ['Stock Receipt Details', '/stock_receipt_details'],
      ].map(([title, url], index) => ({ title, url, is_hidden: true, sort_order: index + 11 })),
    ],
  },
  {
    title: 'Customers',
    icon: 'people',
    sort_order: 25,
    children: [
      { title: 'Customer List', url: '/customer_list', sort_order: 1 },
      { title: 'Add Customer', url: '/add_customer', is_hidden: true, sort_order: 11 },
      { title: 'Edit Customer', url: '/edit_customer', is_hidden: true, sort_order: 12 },
      { title: 'Customer Details', url: '/customer_details', is_hidden: true, sort_order: 13 },
      { title: 'Customer Addresses', url: '/customer_address_list', is_hidden: true, sort_order: 14 },
      { title: 'Add Customer Address', url: '/add_customer_address', is_hidden: true, sort_order: 15 },
      { title: 'Edit Customer Address', url: '/edit_customer_address', is_hidden: true, sort_order: 16 },
    ],
  },
  {
    title: 'Orders',
    icon: 'cart',
    sort_order: 27,
    children: [
      { title: 'Customer Orders', url: '/customer_order_list', sort_order: 1 },
      { title: 'Add Customer Order', url: '/add_customer_order', is_hidden: true, sort_order: 11 },
      { title: 'Edit Customer Order', url: '/edit_customer_order', is_hidden: true, sort_order: 12 },
      { title: 'Customer Order Details', url: '/customer_order_details', is_hidden: true, sort_order: 13 },
      { title: 'Confirm Customer Order', url: '/confirm_customer_order', is_hidden: true, sort_order: 14 },
      { title: 'Cancel Customer Order', url: '/cancel_customer_order', is_hidden: true, sort_order: 15 },
    ],
  },
  {
    title: 'Delivery',
    icon: 'truck',
    sort_order: 30,
    children: [
      { title: 'Delivery Routes', url: '/delivery_route_list', sort_order: 1 },
      { title: 'Add Delivery Route', url: '/add_delivery_route', is_hidden: true, sort_order: 2 },
      { title: 'Edit Delivery Route', url: '/edit_delivery_route', is_hidden: true, sort_order: 3 },
      { title: 'Delivery Zones', url: '/delivery_zone_list', is_hidden: true, sort_order: 10 },
      { title: 'Add Delivery Zone', url: '/add_delivery_zone', is_hidden: true, sort_order: 11 },
      { title: 'Edit Delivery Zone', url: '/edit_delivery_zone', is_hidden: true, sort_order: 12 },
      { title: 'Delivery Zone Details', url: '/delivery_zone_details', is_hidden: true, sort_order: 13 },
    ],
  },
  {
    title: 'Administration',
    icon: 'shield-lock',
    sort_order: 90,
    children: [
      { title: 'Admin List', url: '/admin_lists', sort_order: 1 },
      { title: 'Menu List', url: '/menu_list', sort_order: 2 },
      { title: 'Activity Logs', url: '/activity_logs', sort_order: 3 },
      { title: 'Add Admin', url: '/add_admin', is_hidden: true, sort_order: 11 },
      { title: 'Edit Admin', url: '/edit_admin', is_hidden: true, sort_order: 12 },
      { title: 'Add Menu', url: '/add_menu', is_hidden: true, sort_order: 13 },
      { title: 'Edit Menu', url: '/edit_menu', is_hidden: true, sort_order: 14 },
    ],
  },
  {
    title: 'Products',
    icon: 'box',
    sort_order: 10,
    children: [
      { title: 'Categories', url: '/category_list', sort_order: 1 },
      { title: 'Units', url: '/unit_list', sort_order: 2 },
      { title: 'Product List', url: '/product_list', sort_order: 3 },
      { title: 'Product Prices', url: '/product_price_list', sort_order: 4 },
      { title: 'Add Category', url: '/add_category', is_hidden: true, sort_order: 11 },
      { title: 'Edit Category', url: '/edit_category', is_hidden: true, sort_order: 12 },
      { title: 'Add Unit', url: '/add_unit', is_hidden: true, sort_order: 13 },
      { title: 'Edit Unit', url: '/edit_unit', is_hidden: true, sort_order: 14 },
      { title: 'Add Product', url: '/add_product', is_hidden: true, sort_order: 15 },
      { title: 'Edit Product', url: '/edit_product', is_hidden: true, sort_order: 16 },
      { title: 'Product Details', url: '/product_details', is_hidden: true, sort_order: 17 },
      { title: 'Update Price', url: '/update_product_price', is_hidden: true, sort_order: 18 },
      { title: 'Price History', url: '/product_price_history', is_hidden: true, sort_order: 19 },
    ],
  },
  {
    title: 'Inventory',
    icon: 'building',
    sort_order: 20,
    children: [
      { title: 'Warehouses', url: '/warehouse_list', sort_order: 1 },
      { title: 'Storage Zones', url: '/storage_zone_list', sort_order: 2 },
      { title: 'Stock Overview', url: '/stock_overview', sort_order: 3 },
      { title: 'Inventory Batches', url: '/inventory_batch_list', sort_order: 4 },
      { title: 'Stock Adjustments', url: '/stock_adjustment_list', sort_order: 5 },
      { title: 'Wastage', url: '/wastage_list', sort_order: 6 },
      { title: 'Quality Hold', url: '/quality_hold_list', sort_order: 7 },
      { title: 'Storage Transfers', url: '/storage_transfer_list', sort_order: 8 },
      { title: 'Expiry Monitoring', url: '/expiry_monitoring', sort_order: 9 },
      { title: 'Stock Movements', url: '/stock_movement_list', sort_order: 10 },
      { title: 'Add Warehouse', url: '/add_warehouse', is_hidden: true, sort_order: 11 },
      { title: 'Edit Warehouse', url: '/edit_warehouse', is_hidden: true, sort_order: 12 },
      { title: 'Add Storage Zone', url: '/add_storage_zone', is_hidden: true, sort_order: 13 },
      { title: 'Edit Storage Zone', url: '/edit_storage_zone', is_hidden: true, sort_order: 14 },
      { title: 'Inventory Batch Details', url: '/inventory_batch_details', is_hidden: true, sort_order: 15 },
      { title: 'Adjust Stock', url: '/adjust_stock', is_hidden: true, sort_order: 16 },
      { title: 'Stock Adjustment Details', url: '/stock_adjustment_details', is_hidden: true, sort_order: 17 },
      { title: 'Register Wastage', url: '/register_wastage', is_hidden: true, sort_order: 18 },
      { title: 'Wastage Details', url: '/wastage_details', is_hidden: true, sort_order: 19 },
      { title: 'Inspect Quality Hold', url: '/inspect_quality_hold', is_hidden: true, sort_order: 20 },
      { title: 'Quality Inspection Details', url: '/quality_inspection_details', is_hidden: true, sort_order: 21 },
      { title: 'Transfer Stock', url: '/transfer_stock', is_hidden: true, sort_order: 22 },
      { title: 'Storage Transfer Details', url: '/storage_transfer_details', is_hidden: true, sort_order: 23 },
      { title: 'Stock Movement Details', url: '/stock_movement_details', is_hidden: true, sort_order: 24 },
    ],
  },
];

export async function seed_menus() {
  await Promise.all([Admin.createIndexes(), Menu.createIndexes(), ActivityLog.createIndexes()]);
  const options = { upsert: true, returnDocument: 'after', lean: true, includeResultMetadata: true };
  let created = 0;
  let total = 1;

  const dashboard = await Menu.findOneAndUpdate(
    { url: '/dashboard' },
    { $setOnInsert: { title: 'Dashboard', type: 'parent', url: '/dashboard', icon: 'grid', sort_order: 1 } },
    options,
  );
  if (!dashboard.lastErrorObject.updatedExisting) created += 1;

  for (const { children, ...group } of menu_groups) {
    const parent = await Menu.findOneAndUpdate(
      { type: 'parent', title: group.title, parent_menu: null },
      { $setOnInsert: { type: 'parent', ...group } },
      options,
    );
    if (!parent.lastErrorObject.updatedExisting) created += 1;
    for (const child of children) {
      const result = await Menu.findOneAndUpdate(
        { url: child.url },
        { $setOnInsert: { type: 'child', parent_menu: parent.value._id, ...child } },
        options,
      );
      if (result.lastErrorObject.updatedExisting) continue;
      created += 1;
      // Delivery routes replace the map zones. The zone menus and their grants stay, and a later change in Menu List is kept.
      if (child.url === '/delivery_route_list') await Menu.updateOne({ url: '/delivery_zone_list' }, { $set: { is_hidden: true } });
    }
    total += children.length + 1;
  }
  return { created, total };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { get_config } = await import('../../shared/config/env.js');
  await mongoose.connect(get_config().MONGO_URI, { serverSelectionTimeoutMS: 10_000, autoIndex: false });
  try {
    const { created, total } = await seed_menus();
    console.log(`Menus: ${created} created, ${total - created} already present.`);
  } finally {
    await mongoose.disconnect();
  }
}
