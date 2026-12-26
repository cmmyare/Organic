import { list_district, district_form, save_district, update_district_status } from '../controllers/district_controller.js';

export default function (app) {
  app.route('/district_list').get(list_district);
  app.route('/add_district').get(district_form);
  app.route('/edit_district').post(district_form);
  app.route('/save_district_details').post(save_district);
  app.route('/update_district_details').post(save_district);
  app.route('/update_district_status').post(update_district_status);
}
