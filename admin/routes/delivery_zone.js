import {
  list_delivery_zone, delivery_zone_form, delivery_zone_details, save_delivery_zone, update_delivery_zone_status, delivery_zone_by_location, city_delivery_zones,
} from '../controllers/delivery_zone_controller.js';

export default function (app) {
  app.route('/delivery_zone_list').get(list_delivery_zone);
  app.route('/add_delivery_zone').get(delivery_zone_form);
  app.route('/edit_delivery_zone').post(delivery_zone_form);
  app.route('/delivery_zone_details').post(delivery_zone_details);
  app.route('/save_delivery_zone').post(save_delivery_zone);
  app.route('/update_delivery_zone').post(save_delivery_zone);
  app.route('/update_delivery_zone_status').post(update_delivery_zone_status);
  app.route('/get_delivery_zone_by_location').post(delivery_zone_by_location);
  app.route('/get_city_delivery_zones').post(city_delivery_zones);
}
