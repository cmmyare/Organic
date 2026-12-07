import { rateLimit } from 'express-rate-limit';
import { require_admin, require_general_admin } from '../middleware/auth.js';
import {
  login,
  logout,
  dashboard,
  list_admin,
  add_admin,
  edit_admin,
  save_admin_details,
  update_admin_details,
  update_admin_status,
  reset_admin_password,
  list_activity_logs,
} from '../controllers/admin_controller.js';

const login_limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false });

export default function (app) {
  app.route('/login')
    .get(login)
    .post(login_limiter, login);

  app.use(require_admin);

  app.get('/', (req, res) => res.redirect('/dashboard'));
  app.route('/dashboard').get(dashboard);
  app.route('/logout').post(logout);

  app.route('/admin_lists')
    .all(require_general_admin)
    .get(list_admin)
    .post(list_admin);

  app.route('/add_admin')
    .all(require_general_admin)
    .get(add_admin)
    .post(add_admin);

  app.route('/edit_admin').all(require_general_admin).post(edit_admin);

  app.route('/save_admin_details').all(require_general_admin).post(save_admin_details);

  app.route('/update_admin_details').all(require_general_admin).post(update_admin_details);

  app.route('/update_admin_status').all(require_general_admin).post(update_admin_status);

  app.route('/reset_admin_password').all(require_general_admin).post(reset_admin_password);

  app.route('/activity_logs')
    .get(list_activity_logs)
    .post(list_activity_logs);
}
