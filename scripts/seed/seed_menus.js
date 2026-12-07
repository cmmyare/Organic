import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { Admin } from '../../shared/models/admin.js';
import { Menu } from '../../shared/models/menu.js';
import { ActivityLog } from '../../shared/models/activity_log.js';

const administration_children = [
  { title: 'Admin List', url: '/admin_lists', icon: 'people', sort_order: 1 },
  { title: 'Menu List', url: '/menu_list', icon: 'list', sort_order: 2 },
  { title: 'Activity Logs', url: '/activity_logs', icon: 'clock-history', sort_order: 3 },
  { title: 'Add Admin', url: '/add_admin', is_hidden: true, sort_order: 11 },
  { title: 'Edit Admin', url: '/edit_admin', is_hidden: true, sort_order: 12 },
  { title: 'Add Menu', url: '/add_menu', is_hidden: true, sort_order: 13 },
  { title: 'Edit Menu', url: '/edit_menu', is_hidden: true, sort_order: 14 },
];

export async function seed_menus() {
  await Promise.all([Admin.createIndexes(), Menu.createIndexes(), ActivityLog.createIndexes()]);
  const options = { upsert: true, returnDocument: 'after', lean: true, includeResultMetadata: true };
  let created = 0;

  const dashboard = await Menu.findOneAndUpdate(
    { url: '/dashboard' },
    { $setOnInsert: { title: 'Dashboard', type: 'parent', url: '/dashboard', icon: 'speedometer', sort_order: 1 } },
    options,
  );
  if (!dashboard.lastErrorObject.updatedExisting) created += 1;

  const administration = await Menu.findOneAndUpdate(
    { type: 'parent', title: 'Administration', parent_menu: null },
    { $setOnInsert: { title: 'Administration', type: 'parent', icon: 'shield-lock', sort_order: 90 } },
    options,
  );
  if (!administration.lastErrorObject.updatedExisting) created += 1;

  for (const child of administration_children) {
    const result = await Menu.findOneAndUpdate(
      { url: child.url },
      { $setOnInsert: { type: 'child', parent_menu: administration.value._id, ...child } },
      options,
    );
    if (!result.lastErrorObject.updatedExisting) created += 1;
  }
  return { created, total: administration_children.length + 2 };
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
