import { inventory_list, inventory_batch_details } from '../controllers/inventory_controller.js';

export default function (app) {
  app.route('/stock_overview').get(inventory_list);
  app.route('/inventory_batch_list').get(inventory_list).post(inventory_list);
  app.route('/inventory_batch_details').post(inventory_batch_details);
}
