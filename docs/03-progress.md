# Progress

Status values: NOT STARTED · IN PROGRESS · BLOCKED · DONE (DONE requires acceptance evidence).

| Date | Task | Status | Commit / tests | Blockers / next step |
|---|---|---|---|---|
| 2026-11-25 | 01 Foundation | DONE | 6db1399 + simplification; 29/29 tests, lint clean, live Atlas `organic` ready on both servers | — |
| 2026-11-27 | 02 Auth | DONE | 40/40 tests, lint clean; founder signed in live (hosted Redis, `seed:admin`), dashboard shows mongo ✓ session_redis ✓ | Nov 28 · Part 03 RBAC |
| 2026-12-07 | 03 Admin management & dynamic menus | IN REVIEW | 55/55 tests, lint clean; not committed (founder review first) | Founder: `seed:menus` on dev DB, manual browser check, then commit |
| 2026-12-08 | Admin redesign + 04 Master data (mandatory) | IN REVIEW | 67/67 tests, lint clean; browser-checked on `organic_test`; not committed | Founder review → `seed:menus`, `seed:master_data` on dev DB → commit |
| 2026-12-08 | 05 Products (stretch) | IN REVIEW | Included in 67/67; image upload BLOCKED (no S3 credentials) | S3 credentials for image upload |

---

## 2026-12-08 · Admin redesign, Day 04 master data, Day 05 products · IN REVIEW

**Scope:** admin interface redesign (navy/white/green, light/dark, sticky header, collapsible DB-driven sidebar,
standard list layout), categories, units, warehouses, storage zones (mandatory), products (stretch). Accelerated
calendar from Dec 08.

**New files**
- Models: `shared/models/{category,unit,warehouse,storage_zone,product}.js`
- Routes/controllers: `admin/routes/{category,unit,warehouse,storage_zone,product}.js`, `admin/controllers/<same>_controller.js`
- Views: `admin/views/{category,unit,warehouse,storage_zone}/{<x>_list,add_<x>}.ejs`, `admin/views/product/{product_list,add_product,product_details}.ejs`, `partials/{layout_start,layout_end}.ejs`
- `admin/public/js/theme.js`, `admin/public/images/icons.svg`
- `scripts/seed/seed_master_data.js` (+ `npm run seed:master_data`), `tests/integration/catalog.test.js` (12 tests)

**Changed files**
- `origin.css` (admin palette variables, dark mode), `admin.js` (theme/sidebar toggles, unit type and base-unit label helpers), partials `head`, `topbar` (header with profile dropdown + logout POST), `sidebar` (collapsible parents, auto-expanded active parent, icons), `pagination`
- Admin List, Menu List, Activity Logs, Add/Edit Admin, Add/Edit Menu, dashboard, login, error pages → new layout
- `middleware/auth.js` (`action_routes` for 15 new AJAX endpoints), `create_admin_app.js` (module routes, `format_qty`), `activity_log.js` (new target types), `admin_controller.js` (activity log filter), `seed_menus.js` (Products and Inventory groups)
- `tests/integration/admin_management.test.js` (menu counts 27, new sidebar markup)

**Database changes**
- New collections + indexes: `categories` (unique `name_en_normalized`, `name_so_normalized`; `{is_active, sort_order}`), `units` (unique `code`), `warehouses` (unique `code`), `storage_zones` (unique `{warehouse_id, code}`), `products` (unique `sku`; `{category_id, is_active}`; `{selling_unit_id}`)
- Indexes created by `npm run seed:master_data`; menus by `npm run seed:menus` (18 new menus, 11 hidden)

**Pages** (all behind session; POST behind CSRF; grantable to Sub Admins through menus)
- `/category_list`, `/add_category`, `POST /edit_category`; `/unit_list`, `/add_unit`, `POST /edit_unit`; `/warehouse_list`, `/add_warehouse`, `POST /edit_warehouse`; `/storage_zone_list`, `/add_storage_zone`, `POST /edit_storage_zone`; `/product_list`, `/add_product`, `POST /edit_product`, `/product_details`
- AJAX: `/save_<x>_details` (→ `/add_<x>`), `/update_<x>_details`, `/update_<x>_status` (→ `/edit_<x>`)

**Commands run and results**
- Before: `npm test` 1st run 43/56 pass (13 failures from an Atlas connection stall), rerun 55/55; lint clean
- After: `npm test` → 67 tests, 67 pass, 0 fail; `npm run lint` → no problems
- First run of `catalog.test.js`: 11/12 (test data omitted `low_stock_threshold_base` on update; fixed in the test); one Day 03 assertion updated for the new sidebar markup
- Browser check (throwaway server on `organic_test`, port 3011, generated test admin): dashboard, sidebar groups and icons, Product List layout, Action dropdown, dark mode + persistence across pages, sidebar collapse/expand, Add Product AJAX field error (1.5 PCS) and successful save, mobile 375 px offcanvas menu, Admin List in light mode

**Acceptance (automated, `catalog.test.js`)**
- Master data seed idempotent (4 then 0), no Fish; pages need a session
- Category create/edit, normalized duplicate EN/SO names on create and edit, status, search/status filters
- Unit create, duplicate code (case-insensitive), COUNT decimals rejected, wrong base unit, fractional factor
- Warehouse create, duplicate code, field validation; storage zone: unknown/inactive warehouse, bad type, duplicate code per warehouse, activation blocked under inactive warehouse, inactive warehouse not offered, filters
- Products: mango 1/1 PCS, potato 500/500 g; 1.5 pieces, off-grid increment, zero, inactive category, unknown unit, duplicate SKU rejected; list shows "1 PCS"/"1 kg"; details "500 g"/"20 kg"; no inventory collections created
- Used unit: type/factor change rejected, rename allowed; product cannot be activated under an inactive category
- Sub Admin: only granted menu in sidebar; ungranted pages 403 and AJAX 403 `FORBIDDEN`; hidden grant enables add page, edit still 403
- CSRF required on all new POST endpoints; type 0 sidebar shows all modules with active parent expanded; inactive menu hidden
- Activity log entries for create/update/status of every module with before/after and request ID; no secrets

**Not verified / blocked**
- Product image upload: BLOCKED (no S3-compatible credentials configured)
- Dev `organic` database not seeded and real Redis sessions not exercised (founder manual check)
- Prices, procurement, stock, warehouse transfers: not started (by design)

---

## 2026-12-07 · Part 03 Admin management & dynamic menus · IN REVIEW

**Scope (founder brief, revised):** two admin types only (0 Admin, 1 Sub Admin; no roles), menu management,
DB-driven sidebar per permissions, admin management (list/add/edit/activate/deactivate/reset password/assigned
menus), server-side authorization for every page and AJAX endpoint, activity logs, idempotent menu initialization.

**New files**
- `shared/models/activity_log.js` — `activity_logs` (actor, action, target, before/after, request_id, created_at); indexes `{created_at}`, `{target_id, created_at}`
- `admin/routes/menu.js`, `admin/controllers/menu_controller.js` — menu list/add/edit + AJAX save/update/status/get_menu_by_ids
- `admin/views/admin/{admin_list,add_admin,activity_logs}.ejs`, `admin/views/menu/{menu_list,add_menu}.ejs`, `admin/views/partials/pagination.ejs`
- `scripts/seed/seed_menus.js` + `npm run seed:menus` — idempotent initial menus + indexes
- `tests/integration/admin_management.test.js` — 15 tests

**Changed files**
- `shared/models/admin.js` — `phone`, `additional_url_array`; comment (no roles)
- `shared/models/menu.js` — `url` maxlength 200, unique partial index on `url`
- `admin/middleware/auth.js` — `additional_url_array` grants, `action_routes` map, `require_general_admin`, JSON 403 for AJAX, session permission snapshot, `/` always allowed
- `admin/routes/admin.js` — founder `export default function (app)` pattern; admin management + activity logs routes
- `admin/controllers/admin_controller.js` — list/add/edit/save/update/status/reset password, activity logs, `check_admin_form` (login/logout/dashboard unchanged)
- `admin/create_admin_app.js` — registers admin then menu routes; `format_date` (APP_TIMEZONE); `admin/index.js` passes timezone
- `admin/views/partials/sidebar.ejs` — no hardcoded Dashboard; current page highlight (hidden pages highlight their list)
- `admin/public/js/admin.js` — AJAX forms with field errors, select-all, type toggle, status actions, reset password and permission modals; `origin.css` table/pagination styles
- `eslint.config.js` (`bootstrap` browser global), `package.json` (`seed:menus`, serial test files)
- Docs: `CLAUDE.md`, `README.md`, spec §04 revision note, decision log

**Database changes**
- `admins`: new fields `phone` (default null), `additional_url_array` (default []); existing documents need no migration
- `menus`: new unique partial index `url_1` (strings only)
- New collection `activity_logs` with two indexes
- Indexes are created by `npm run seed:menus` (Mongoose `autoIndex` stays off)

**Routes (admin :3001, all behind session + CSRF on POST)**
- Type 0 only: `/admin_lists` (GET/POST), `/add_admin` (GET/POST), `POST /edit_admin`, `/save_admin_details`, `/update_admin_details`, `/update_admin_status`, `/reset_admin_password`; `/menu_list` (GET/POST), `/add_menu` (GET/POST), `POST /edit_menu`, `/save_menu_details`, `/update_menu_details`, `/update_menu_status`, `/get_menu_by_ids`
- Grantable: `/activity_logs` (GET/POST)

**Commands run and results**
- `npm test` → 55 tests, 55 pass, 0 fail (40 existing + 15 new; first run of the new file 13/15, both failures were test regexes matching the sidebar/topbar links, fixed in the tests)
- `npm run lint` → no problems
- Browser check on a throwaway server against `organic_test` (port 4001): admin list, action dropdown, add admin picker, Select all, AJAX field errors, menu list render correctly; only console error was the intended 400 from submitting an empty form

**Acceptance (automated, `admin_management.test.js`)**
- `seed_menus` creates 9 menus (5 visible, 4 hidden) and a second run creates 0
- Management pages need a session; type 0 opens all; sidebar from DB, current page highlighted, hidden menus absent
- Menu create/edit; validation: child needs a parent, duplicate URL, unsafe URL, child-as-parent, parent with children → child
- Admin create/edit; grants saved as ObjectIds split visible/hidden; duplicate email; short password; unknown menu; edit form pre-selects grants; type 0 keeps no grants; list filters
- Type 1: only granted children + their parents in sidebar; hidden granted page accessible; ungranted, management and unmapped pages 403
- Session holds the permission snapshot (`admin_type`, allowed URLs, additional menu IDs, menu tree)
- Every management page/AJAX endpoint → 403 JSON `FORBIDDEN` for a Sub Admin; escalation blocked even with management menus granted
- Permission removal/restore applies on the next request without re-login
- Inactive child and inactive parent hide and block (incl. hidden child)
- Last active Admin cannot be deactivated or demoted (409); self-deactivation blocked (400)
- Deactivation revokes sessions; password reset revokes sessions, old password rejected, own reset keeps own session
- Activity log entries for all admin/menu actions with actor, request ID, before/after; no password fields or hashes

**Founder follow-up (same day):** single `login` controller for GET/POST, `logout`, `dashboard`; validation inlined (no `check_*_form`, no auth helpers); comments removed; field `password_hash` renamed to `password`. 55/55 tests, lint clean. Existing dev admins need one rename: `db.admins.updateMany({ password_hash: { $exists: true } }, { $rename: { password_hash: "password" } })`.

**MD5 (founder decision, same day):** passwords now MD5 hex (`node:crypto`); `bcryptjs` removed. 55/55 tests, lint clean. Existing dev admin must have its password set again (see README / final report).

**Not verified yet:** `seed:menus` against the dev `organic` database and the pages with the real Redis session
store (founder manual check). Concurrent demotion of the last two Admins at the same instant is not prevented
(check-then-update).

**Next:** founder review → commit. Do not start Day 04 before sign-off.

---

## 2026-11-27 · Part 02 Auth · DONE

**Live check (founder):** hosted Redis in `SESSION_REDIS_URL`, first general admin created with `seed:admin`,
signed in at http://127.0.0.1:3001 → dashboard with "General Admin" + Sign out; system status mongo ✓, session_redis ✓.

**Scope:** admin model, seed type 0, login/logout, password hash, Redis session 900 s rolling, CSRF, auth
middleware; tests for fixation and idle expiry. Plus (founder request) menu model and DB-driven sidebar.
Menu list/add/edit pages stay on Day 03.

**Changed / new files**
- `shared/models/admin.js` — name, `email_normalized` (unique), `password_hash` (not selected by default), `type` 0/1, `url_array` (menu IDs), `is_active`, `auth_version`, `last_login_at`
- `shared/models/menu.js` — title, status, is_setting, is_hidden, type parent/child, parent_menu, url, icon, sort_order; index `{status, sort_order}`
- `scripts/seed/seed_admin.js` + `npm run seed:admin` — one-time first type 0 admin, creates admins/menus indexes
- `admin/routes/admin.js` (replaces `page_routes.js`), `admin/controllers/admin_controller.js`, `admin/middleware/auth.js`
- `admin/create_admin_app.js` — body parsing, `express-session` (cookie `origin_admin_sid`, httpOnly, sameSite lax, secure when deployed, 900 s, rolling, saveUninitialized false), CSRF, routes
- `admin/index.js` — requires `SESSION_REDIS_URL`; `RedisStore` (prefix `origin:<env>:admin_sess:`, ttl 900)
- `shared/config/redis_connection.js` — node-redis client, offline queue disabled (fails closed)
- Views: new `pages/login.ejs`; `head` CSRF meta; `topbar` admin name + sign-out form; `sidebar` from `menu_tree`; `admin.js` AJAX CSRF header + 401 redirect; CSS for login and menu groups
- Tests: new `tests/integration/admin_auth.test.js`; `health.test.js` updated for login-first admin
- Dependencies added (pinned): express-session 1.19.0, connect-redis 11.0.0, redis 6.4.0, bcryptjs 3.0.3, express-rate-limit 8.7.5. Removed: ioredis.

**Routes (admin :3001)**
- Public: `GET /login`, `POST /login` (rate limit 10 failed attempts / 15 min / IP)
- Protected: `GET /` → `/dashboard`, `GET /dashboard`, `POST /logout`; every other path needs a session and, for type 1, a granted active menu whose url matches (exact or sub-path)

**Commands run and results**
- `npm test` → 40 tests, 40 pass, 0 fail (first run 39/40: the idle-expiry test's 1.5 s window was shorter than Atlas round-trips; widened to 3 s)
- `npm run lint` → no problems
- `node admin/index.js` without `SESSION_REDIS_URL` → exits with fatal "admin sessions require Redis" (fails closed)
- `seed:admin` input checks: bad email / missing / short password → usage error, exit 1, no DB write

**Acceptance (automated, `admin_auth.test.js`)**
- Unauthenticated pages → 302 `/login`; AJAX → 401 JSON
- Login without CSRF → 403; wrong password and unknown email → same generic 401; email case-insensitive
- Session fixation: session ID changes on login; pre-login cookie cannot open `/dashboard`
- Type 0 sees all active visible menus; inactive parent hides children; hidden menus not in sidebar
- Type 1 sees only granted menus; direct URL to ungranted menu → 403; granted under inactive parent → 403; hidden granted → allowed; `/productsx` does not match `/products`
- Logout needs CSRF, destroys session, clears cookie
- Idle expiry: activity keeps the session alive (rolling); idle longer than the timeout → login
- `auth_version` bump or deactivation revokes live sessions; inactive admin cannot log in

**Not verified yet:** real 900 s timeout in a browser, and the login rate limiter (not covered by an automated test).

**Migrations / indexes:** `admins.email_normalized` unique, `menus {status, sort_order}`, both created by `seed:admin`
(Mongoose `autoIndex` stays off).

**Security checks:** passwords bcrypt cost 12, never logged or selected by default; generic login errors with a
dummy-hash compare for unknown emails; session regenerated on login; Redis-only sessions, admin will not start
without Redis and fails closed when Redis is down; CSRF on every state change incl. login/logout and AJAX; grants
re-read from DB each request; health/static never create sessions.

**Next:** founder adds Redis URL → `seed:admin` → sign in. Then Nov 28 · Part 03 RBAC.

---

## 2026-11-25 · Part 01 Foundation · DONE

**Scope:** repo init (ESM), env validation, admin :3001 and API :3002 as independent processes,
Mongo/Redis connectors, health endpoints, Bootstrap layout.

**Files (current)**
- `package.json`, `package-lock.json` — ESM, pinned deps; scripts `dev:admin`, `dev:api`, `start:admin`, `start:api`, `test`, `test:unit`, `test:integration`, `lint`
- `.env.example`, `.gitignore`, `.gitattributes`, `eslint.config.js`, `README.md`, `CLAUDE.md`
- `shared/config/env.js` — zod validation, fails fast; `SESSION_REDIS_URL` required in staging/production only
- `shared/config/logger.js` — pino with redaction; `mask_connection_uri`
- `shared/config/mongo_connection.js`, `shared/config/redis_connection.js` — connectors + readiness checks
- `shared/utils/health_router.js`, `request_id.js`, `run_server.js` (graceful shutdown); `shared/constants/brand.js`
- `admin/` — `create_admin_app.js`, `index.js`, `routes/page_routes.js`, EJS partials/pages, `public/{css,js,images}`
- `app/` — `create_api_app.js` (JSON envelope, 404/400/413/500), `index.js`
- `tests/unit/env.test.js`, `tests/integration/health.test.js`
- `docs/01-master-spec.md`, `02-daily-plan.md`, `03-progress.md`, `04-decision-log.md`

**Routes**
- Admin :3001 — `GET /` → `/dashboard`, `GET /dashboard`, `GET /health/live`, `GET /health/ready`, static `/public/*`, `/vendor/bootstrap/*`, `/vendor/jquery/*`
- API :3002 — `GET /health/live`, `GET /health/ready`; any other path → JSON 404 envelope

**Simplification (same day, founder request)** — removed with no loss of working functionality:
- 15 `.gitkeep` files / empty folders (controllers, middleware, validators, models, services, repositories, integrations, scripts/seed, scripts/migrations, tests/e2e, openapi, postman)
- Empty `app/routes/v1/{customer,provider}` routers (404 handler already covers `/api/v1/*`)
- `worker/index.js`, `dev:worker`/`start:worker` scripts, `QUEUE_REDIS_URL`, queue Redis option → return Day 11
- Placeholder `seed` script → real seed Day 02; `ecosystem.config.cjs` → staging deploy Dec 30
- Duplicate `assets/logo.svg`; `admin/views/layouts/README.md` (note moved into `CLAUDE.md`)
- Fixed: log redaction hid every `code` field (error codes showed `[REDACTED]`); now only `req.body.code`
- Added the progressive-architecture principle to `CLAUDE.md` and the decision log

**Commands run and results**
- `npm test` → 29 tests, 29 pass, 0 fail
- `npm run lint` → no problems
- Live run against Atlas (`db: organic`) on spare ports 4001/4002: admin `/health/live` 200, `/health/ready` 200 (mongo ok, session_redis not_configured), `/dashboard` 200; API `/health/live` 200, `/health/ready` 200, unknown route 404 JSON
- Independence: stopped the API process → API port refused, admin `/health/ready` still 200

**Migrations / indexes:** none. Mongoose `autoIndex` disabled.

**Security checks:** `.env` git-ignored; config errors show key names only; Mongo URI masked in logs; pino redacts
password/token/otp/cookie/authorization; helmet headers; `x-powered-by` off; request IDs validated; servers bind
`127.0.0.1`; health output has no hostnames or secrets.

**Open decisions / blockers**
1. Redis for Day 02 sessions: local Redis (Docker/Memurai) or a hosted Redis URL.

**Next task:** Nov 26 · Part 02 Auth.
