import { require_general_admin } from '../middleware/auth.js';
import {
  list_menu,
  add_menu,
  edit_menu,
  update_menu_details,
  update_menu_status,
  save_menu_details,
  get_menu_by_ids,
} from '../controllers/menu_controller.js';

export default function (app) {
  app.route('/menu_list')
    .all(require_general_admin)
    .get(list_menu)
    .post(list_menu);

  app.route('/add_menu')
    .all(require_general_admin)
    .get(add_menu)
    .post(add_menu);

  app.route('/edit_menu').all(require_general_admin).post(edit_menu);

  app.route('/update_menu_details').all(require_general_admin).post(update_menu_details);

  app.route('/update_menu_status').all(require_general_admin).post(update_menu_status);

  app.route('/save_menu_details').all(require_general_admin).post(save_menu_details);

  app.route('/get_menu_by_ids').all(require_general_admin).post(get_menu_by_ids);
}
