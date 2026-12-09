import {
  list_category,
  add_category,
  edit_category,
  save_category_details,
  update_category_details,
  update_category_status,
} from '../controllers/category_controller.js';

export default function (app) {
  app.route('/category_list')
    .get(list_category)
    .post(list_category);

  app.route('/add_category').get(add_category);

  app.route('/edit_category').post(edit_category);

  app.route('/save_category_details').post(save_category_details);

  app.route('/update_category_details').post(update_category_details);

  app.route('/update_category_status').post(update_category_status);
}
