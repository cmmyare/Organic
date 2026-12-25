import {
  list_customer_order, customer_order_form, customer_order_details, customer_order_quote, save_customer_order_draft, confirm_customer_order,
  cancel_customer_order, search_order_customer, order_customer_options, search_order_product,
} from '../controllers/customer_order_controller.js';

export default function (app) {
  app.route('/customer_order_list').get(list_customer_order).post(list_customer_order);
  app.route('/add_customer_order').get(customer_order_form);
  app.route('/edit_customer_order').post(customer_order_form);
  app.route('/customer_order_details').post(customer_order_details);
  app.route('/get_customer_order_quote').post(customer_order_quote);
  app.route('/save_customer_order_draft').post(save_customer_order_draft);
  app.route('/update_customer_order_draft').post(save_customer_order_draft);
  app.route('/confirm_customer_order').post(confirm_customer_order);
  app.route('/cancel_customer_order').post(cancel_customer_order);
  app.route('/get_order_customers').post(search_order_customer);
  app.route('/get_order_customer_options').post(order_customer_options);
  app.route('/get_order_products').post(search_order_product);
}
