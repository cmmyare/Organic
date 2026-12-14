import { inventory_list, inventory_batch_details, inventory_history, inventory_history_details } from '../controllers/inventory_controller.js';
import { confirm_inventory_operation, inventory_actions, inventory_operation_form } from '../controllers/inventory_operation_controller.js';

export default function (app) {
  for (const path of ['/stock_overview', '/inventory_batch_list', '/quality_hold_list', '/expiry_monitoring']) {
    app.route(path).get(inventory_list).post(inventory_list);
  }
  app.route('/inventory_batch_details').post(inventory_batch_details);
  for (const path of ['/stock_adjustment_list', '/wastage_list', '/quality_inspection_list', '/storage_transfer_list', '/stock_movement_list']) {
    app.route(path).get(inventory_history).post(inventory_history);
  }
  app.route('/stock_movement_details').post(inventory_history_details);
  for (const action of inventory_actions) {
    app.route(action.form).post(inventory_operation_form);
    app.route(action.save).post(confirm_inventory_operation);
    app.route(action.details).post(inventory_history_details);
  }
}
