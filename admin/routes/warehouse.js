import {
  list_warehouse,
  add_warehouse,
  edit_warehouse,
  save_warehouse_details,
  update_warehouse_details,
  update_warehouse_status,
} from '../controllers/warehouse_controller.js';

export default function (app) {
  app.route('/warehouse_list')
    .get(list_warehouse)
    .post(list_warehouse);

  app.route('/add_warehouse').get(add_warehouse);

  app.route('/edit_warehouse').post(edit_warehouse);

  app.route('/save_warehouse_details').post(save_warehouse_details);

  app.route('/update_warehouse_details').post(update_warehouse_details);

  app.route('/update_warehouse_status').post(update_warehouse_status);
}
