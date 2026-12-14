import { list_supplier, supplier_form, save_supplier, update_supplier_status } from '../controllers/supplier_controller.js';

export default function (app) {
  app.route('/supplier_list').get(list_supplier);
  app.route('/add_supplier').get(supplier_form);
  app.route('/edit_supplier').post(supplier_form);
  app.route('/supplier_details').post(supplier_form);
  app.route('/save_supplier_details').post(save_supplier);
  app.route('/update_supplier_details').post(save_supplier);
  app.route('/update_supplier_status').post(update_supplier_status);
}

