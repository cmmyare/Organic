import { list_city, city_form, save_city, update_city_status } from '../controllers/city_controller.js';

export default function (app) {
  app.route('/city_list').get(list_city);
  app.route('/add_city').get(city_form);
  app.route('/edit_city').post(city_form);
  app.route('/city_details').post(city_form);
  app.route('/save_city_details').post(save_city);
  app.route('/update_city_details').post(save_city);
  app.route('/update_city_status').post(update_city_status);
}

