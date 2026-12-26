import { list_delivery_route, delivery_route_form, save_delivery_route, update_delivery_route_status } from '../controllers/delivery_route_controller.js';

export default function (app) {
  app.route('/delivery_route_list').get(list_delivery_route);
  app.route('/add_delivery_route').get(delivery_route_form);
  app.route('/edit_delivery_route').post(delivery_route_form);
  app.route('/save_delivery_route').post(save_delivery_route);
  app.route('/update_delivery_route').post(save_delivery_route);
  app.route('/update_delivery_route_status').post(update_delivery_route_status);
}
