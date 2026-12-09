import {
  list_unit,
  add_unit,
  edit_unit,
  save_unit_details,
  update_unit_details,
  update_unit_status,
} from '../controllers/unit_controller.js';

export default function (app) {
  app.route('/unit_list')
    .get(list_unit)
    .post(list_unit);

  app.route('/add_unit').get(add_unit);

  app.route('/edit_unit').post(edit_unit);

  app.route('/save_unit_details').post(save_unit_details);

  app.route('/update_unit_details').post(update_unit_details);

  app.route('/update_unit_status').post(update_unit_status);
}
