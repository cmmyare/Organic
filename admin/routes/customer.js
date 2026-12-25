import {
  list_customer, customer_form, customer_details, save_customer, update_customer_status, list_customer_address, customer_address_form,
  save_customer_address, set_default_customer_address, update_customer_address_status,
} from '../controllers/customer_controller.js';

export default function (app) {
  app.route('/customer_list').get(list_customer).post(list_customer);
  app.route('/add_customer').get(customer_form);
  app.route('/edit_customer').post(customer_form);
  app.route('/customer_details').post(customer_details);
  app.route('/save_customer_details').post(save_customer);
  app.route('/update_customer_details').post(save_customer);
  app.route('/update_customer_status').post(update_customer_status);
  app.route('/customer_address_list').post(list_customer_address);
  app.route('/add_customer_address').post(customer_address_form);
  app.route('/edit_customer_address').post(customer_address_form);
  app.route('/save_customer_address').post(save_customer_address);
  app.route('/update_customer_address').post(save_customer_address);
  app.route('/set_default_customer_address').post(set_default_customer_address);
  app.route('/update_customer_address_status').post(update_customer_address_status);
}
