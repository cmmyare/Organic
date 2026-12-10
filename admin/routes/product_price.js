import {
  list_product_price,
  update_product_price,
  save_product_price,
  product_price_history,
} from '../controllers/product_price_controller.js';

export default function (app) {
  app.route('/product_price_list')
    .get(list_product_price)
    .post(list_product_price);

  app.route('/update_product_price')
    .get(update_product_price)
    .post(update_product_price);

  app.route('/save_product_price').post(save_product_price);

  app.route('/product_price_history')
    .get(product_price_history)
    .post(product_price_history);
}
