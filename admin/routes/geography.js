import { require_global_admin } from '../middleware/auth.js';
import { geography_list, geography_form, save_geography } from '../controllers/geography_controller.js';

export default function (app) {
  for (const kind of ['country', 'region']) {
    app.route('/' + kind + '_list').get(geography_list);
    app.route('/add_' + kind).all(require_global_admin).get(geography_form);
    app.route('/edit_' + kind).all(require_global_admin).post(geography_form);
    app.route('/' + kind + '_details').post(geography_form);
    app.route('/save_' + kind + '_details').all(require_global_admin).post(save_geography);
    app.route('/update_' + kind + '_details').all(require_global_admin).post(save_geography);
    app.route('/update_' + kind + '_status').all(require_global_admin).post(save_geography);
  }
}
