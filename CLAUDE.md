# ORIGIN — instructions for Claude

Read `docs/01-master-spec.md` and `docs/02-daily-plan.md` before coding. Work on exactly one daily task at a time.

## Core principle

**Keep the architecture simple. Do not create folders, files, services, utilities or abstractions before they are
required. Develop progressively according to the approved daily work plan.**

- No empty folders, `.gitkeep` files or placeholder modules.
- The repository layout in the master spec (§03) is the target shape, not a checklist to create up front. Add a
  folder (e.g. `shared/models/`, `scripts/seed/`, `worker/`, `openapi/`) on the day a real file needs it.
- No new layer (repository, service, validator, adapter) until a task has real logic for it.
- No npm script that points at a file that doesn't exist.

## Working rules

- Inspect existing code and tests first; propose the smallest change; implement, test, update `docs/03-progress.md`.
- Never claim tests passed without running them (`npm test`, `npm run lint`).
- No new framework, and no change to agreed business rules, without founder approval (record in `docs/04-decision-log.md`).
- Stop and ask on unresolved financial, authentication or inventory decisions. Sandbox adapters must be clearly labelled.
- Never modify unrelated modules, deploy, or run destructive scripts without explicit approval.
- Never commit `.env` or any credential. Never log secrets, OTPs, tokens or payment credentials.

## Stack and conventions

- Node.js ≥ 22, Express 5, JavaScript ES modules (`"type": "module"`), MongoDB Atlas via Mongoose, Redis (`redis`
  node client; `connect-redis` requires it), EJS + Bootstrap 5 + jQuery AJAX for admin.
- Admin code style (founder): one routes file and one controller file per module (`routes/<module>.js` exporting
  `export default function (app) { app.route('/x').get(...).post(...) }`, `controllers/<module>_controller.js`);
  snake_case URLs (`/menu_list`, `/add_menu`, `/edit_menu`, `/save_menu_details`, `/update_menu_details`). Each page
  is a GET (render) and, if it changes data, a POST; add/edit forms and actions save by jQuery AJAX (JSON envelope).
  One controller function per page or action, named for what it does, with no `get_`/`post_` prefix (`login`,
  `logout`, `dashboard`). When a page has both GET and POST, the same function serves both and checks
  `req.method` (e.g. `app.route('/login').get(login).post(login)`). Minimum code: no helper functions; validation
  lives inside each controller function, even when that repeats code. Keep comments to a minimum. Lean, projected
  Mongo queries. Pinned versions (`npm i -E`) with `package-lock.json`.
- The admin password is stored in the `password` field as an MD5 hex digest (`node:crypto`, `select: false`), not `password_hash`. Founder decision; bcrypt was removed.
- List pages (founder layout, every management list): centered "Add …" button, compact search/filter panel with a
  full-width Apply (GET query string), pagination above the table (`partials/pagination.ejs`), full-width compact
  table, Action dropdown in the last column. No large headings or decorative cards. Server-side filtering and
  pagination (20 per page). Add/edit/detail pages are separate pages registered as hidden "additional" menus.
- Admin theme (founder, 2026-12-08): navy/white/green operational palette as CSS variables in `public/css/origin.css`
  (navy #0B2863, action green #198754, page #F3F6FC, table head #EDF1F7, border #DEE2E6, icons #8DA0BF, text
  #344054, active #EAF2FF) with a `[data-bs-theme="dark"]` override. The forest/leaf ORIGIN brand tokens
  (`shared/constants/brand.js`) are for customer app, driver app, website and marketing only. Pages use
  `partials/layout_start.ejs` / `layout_end.ejs`; sidebar icons come from `public/images/icons.svg` (`menu.icon`
  = symbol name without `i-`).
- Quantities: products store `minimum_qty_base`, `increment_qty_base`, `low_stock_threshold_base` as integers in the
  unit's base unit (grams for WEIGHT, pieces for COUNT). Units: COUNT ⇒ base `piece`, no decimals; WEIGHT ⇒ base
  `gram`; `conversion_factor` = base units per selling unit. `app.locals.format_qty` is display-only.
- New filenames, DB fields and JS functions use `snake_case`.
- Money in integer cents; quantities in integer base units (grams or pieces). Never floats for money.
- UTC timestamps; business schedules in `APP_TIMEZONE` (Africa/Mogadishu).
- API envelope: `{success:true,data,meta}` / `{success:false,error:{code,message,fields},request_id}`.
- Controllers thin; business logic in shared services once there is business logic.

## Current layout

- `admin/` — admin server (:3001). `create_admin_app.js` builds the app (testable); `index.js` connects and listens.
  `routes/admin.js` registers `/login` (public), then `app.use(require_admin)`, then dashboard/logout, admin
  management and activity logs; `routes/{menu,category,unit,warehouse,storage_zone,product}.js` are registered after
  it, so they are protected too. Controllers: `admin_controller.js` (login, dashboard, admins, activity logs),
  `menu_controller.js`, `category_controller.js`, `unit_controller.js`, `warehouse_controller.js`,
  `storage_zone_controller.js`, `product_controller.js`. Business modules (categories … products) are grantable to a
  Sub Admin; admin/menu management stays type 0 only.
  `middleware/auth.js`: `csrf_protect`, `require_admin` (session, menu access, sidebar tree, session permission
  snapshot), `require_general_admin` (type 0 only), `action_routes` (AJAX/action endpoint → menu URL that grants it).
  Views: `views/pages/` (login, dashboard, error), `views/admin/` (admin_list, add_admin, activity_logs),
  `views/menu/`, `views/category/`, `views/unit/`, `views/warehouse/`, `views/storage_zone/` (`<x>_list`, `add_<x>`),
  `views/product/` (product_list, add_product, product_details), partials
  `{head,topbar,sidebar,foot,pagination,layout_start,layout_end}.ejs`. `public/js/theme.js` (in `<head>`) applies the
  saved light/dark theme and sidebar state from localStorage. Forms post a hidden
  `_csrf` field, jQuery AJAX sends `X-CSRF-Token`; all page JS lives in `public/js/admin.js` (CSP: no inline scripts).
- Admin types (no roles): 0 = Admin (all active menus); 1 = Sub Admin, only menus whose ObjectIds are in `url_array`
  (visible menus) or `additional_url_array` (hidden menus). MongoDB is the authority: admin + active menus are
  re-read on every protected request; the session keeps only a snapshot. Access = granted, active menu `url` (exact
  or sub-path) or an `action_routes` entry; anything else is 403 for a Sub Admin (default deny). An inactive parent
  hides and blocks its children. Admin/menu management is type 0 only. Never hardcode business menus in the sidebar.
- Every admin/menu/master-data/product change writes an `activity_logs` entry (actor, action, target, before/after, request ID); never
  passwords, hashes, tokens or session data. The last active type 0 admin cannot be deactivated or demoted.
- `shared/models/` — `admin.js`, `menu.js`, `activity_log.js`, `category.js`, `unit.js`, `warehouse.js`,
  `storage_zone.js`, `product.js`. `scripts/seed/seed_admin.js` — one-time first type 0
  admin + indexes. `scripts/seed/seed_menus.js` — idempotent initial menus + indexes (exports `seed_menus` for tests). `scripts/seed/seed_master_data.js` —
  idempotent Fruits, Vegetables, PCS, KG + catalog indexes (exports `seed_master_data`).
- `app/` — customer + provider API (:3002). Same split: `create_api_app.js` / `index.js`.
- `shared/config/` — env validation, logger, Mongo and Redis connections.
- `shared/utils/` — health router, request ID, server start/shutdown. `shared/constants/brand.js` — brand tokens.
- `tests/unit`, `tests/integration` — `node:test` + supertest.
- Never import one server's `index.js` from another; share code through `shared/`.

## Commands

- `npm run dev:admin` / `npm run dev:api`
- `npm run seed:admin -- --email <email> --name "<name>"` (password from `ADMIN_SEED_PASSWORD`)
- `npm run seed:menus` (idempotent: inserts missing initial menus only)
- `npm run seed:master_data` (idempotent: Fruits, Vegetables, PCS, KG + catalog indexes)
- `npm test` · `npm run lint` (DB tests use `TEST_MONGO_URI` or the `organic_test` database, never `organic`; test
  files run one at a time because they share that database)
