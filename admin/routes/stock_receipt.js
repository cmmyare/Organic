import { receive_stock, confirm_stock_receiving, stock_receipt_list, stock_receipt_details } from '../controllers/stock_receipt_controller.js';

export default function (app) {
  app.route('/receive_stock').post(receive_stock);
  app.route('/confirm_stock_receiving').post(confirm_stock_receiving);
  app.route('/stock_receipt_list').get(stock_receipt_list);
  app.route('/stock_receipt_details').post(stock_receipt_details);
}
