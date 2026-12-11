import { list_purchase_order, purchase_order_form, purchase_order_details, city_procurement_settings,
  save_purchase_order, cancel_purchase_order } from '../controllers/purchase_order_controller.js';

export default function (app) {
  app.route('/purchase_order_list').get(list_purchase_order);
  app.route('/supplier_purchase_history').get(list_purchase_order);
  app.route('/add_purchase_order').get(purchase_order_form);
  app.route('/edit_purchase_order').get(purchase_order_form);
  app.route('/purchase_order_details').get(purchase_order_details);
  app.route('/get_city_procurement_settings').get(city_procurement_settings);
  app.route('/save_purchase_order').post(save_purchase_order);
  app.route('/update_purchase_order').post(save_purchase_order);
  app.route('/confirm_purchase_order').get(purchase_order_details).post(save_purchase_order);
  app.route('/cancel_purchase_order').post(cancel_purchase_order);
}

