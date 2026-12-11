import {
  list_storage_zone,
  add_storage_zone,
  edit_storage_zone,
  save_storage_zone_details,
  update_storage_zone_status,
  storage_types_for_warehouse,
} from '../controllers/storage_zone_controller.js';

export default function (app) {
  app.route('/storage_zone_list')
    .get(list_storage_zone)
    .post(list_storage_zone);

  app.route('/add_storage_zone').get(add_storage_zone);
  app.route('/get_storage_types').get(storage_types_for_warehouse);

  app.route('/edit_storage_zone').post(edit_storage_zone);

  app.route('/save_storage_zone_details').post(save_storage_zone_details);

  app.route('/update_storage_zone_details').post(save_storage_zone_details);

  app.route('/update_storage_zone_status').post(update_storage_zone_status);
}
