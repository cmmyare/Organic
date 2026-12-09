import {
  list_product,
  add_product,
  edit_product,
  product_details,
  save_product_details,
  update_product_details,
  update_product_status,
} from '../controllers/product_controller.js';

export default function (app) {
  app.route('/product_list')
    .get(list_product)
    .post(list_product);

  app.route('/add_product').get(add_product);

  app.route('/edit_product').post(edit_product);

  app.route('/product_details')
    .get(product_details)
    .post(product_details);

  app.route('/save_product_details').post(save_product_details);

  app.route('/update_product_details').post(update_product_details);

  app.route('/update_product_status').post(update_product_status);
}
