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

## Coding standards (founder, permanent, 2026-12-09)

- Straightforward controllers, readable top to bottom: read params → validate (early returns) → (auth is middleware)
  → query → business rules → write → respond. Write the endpoint's logic inside the controller function.
- Write new endpoint logic directly in controllers with `async`/`await`, explicit `if` statements and loops. Use named functions for routes and callbacks only where the framework requires an entry point. Avoid extra helpers, nested functions, ternaries and `||` fallbacks in new code.
- No premature abstractions: no repositories, generic services, adapters or enterprise patterns. Keep the
  `admin/ app/ shared/ docs/ tests/` layout and separate admin/API processes; add a file only for a real feature.
- Shared code only when genuinely reusable or critical across admin/API/worker: authoritative pricing
  (`shared/services/pricing.js`), later inventory reservation, payment verification, recurring order generation.
  Never duplicate critical business logic to avoid a helper. Security middleware, DB connectors and real utilities
  (`shared/utils/`) stay separate.
- snake_case for controller/business function names, variables, DB fields, routes and files (follow established names).
- Store bilingual names in `name_en` and `name_so` only. Apply case-insensitive indexes directly to those fields where uniqueness is required.
- async/await, simple conditions, no deep nesting or complex ternaries, no unused variables/imports, meaningful names,
  projected queries, `mongoose.isValidObjectId` before querying, explicit field allowlists (never spread `req.body`
  into an update).
- No unnecessary comments; keep only non-obvious security, financial or concurrency notes.

## Delivery standard — menu commands and testing prerequisites (founder, permanent, 2026-12-25)

Applies to every task, even when no menus change. Menus and permissions are database-driven, so the founder must be able to set up and test without guessing fields or IDs.

1. Inspect the menu schema, route guards, parent/child conventions, hidden menus and the menu seed first.
2. Give the exact runnable command that registers every required menu (`npm run seed:menus`). It must be idempotent, reuse matching records, and never duplicate menus, overwrite grants or change unrelated menus.
3. List the visible and hidden menus, their real URLs and HTTP methods, how to resolve their IDs by URL, and the permission behind every protected route and AJAX action. Name any reused parent or route.
4. Explain how to grant the menus to a test Type 1 admin, with read-only and edit-enabled accounts. Type 0 needs no menu assignment. Never expand a real admin's privileges.
5. Give the commands that create or locate all master data and fixtures. Create business settings through the admin form when that form is under test, with the menu path, field values and expected IDs.
6. Name the target database and environment, and how to verify the records. Scripts fail closed outside an explicitly selected development or test database. No production credentials, blanket deletes, duplicates on rerun, hardcoded ObjectIds or bypassed validation. Never seed at server startup. Keep existing test records.
7. Give a copy/paste manual test sequence: prerequisites, startup commands, clicks and routes, sample values, expected results, database checks, and actual test and lint results. If no menus or master data are needed, say so.

Run the safe commands and verify the records in the authorized demo database before finishing. The final response has separate **Run these commands before testing** and **Manual test data and steps** sections, with commands in PowerShell blocks.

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
- List and report pages (founder layout, permanent, 2026-12-09), in this order: centered "Add …" button (not on
  read-only reports or logs) → filter fields → final row → full-width compact table → Action dropdown in the last
  column. Filter fields, `col-6 col-md-3` each, from the left: search type selector (`search_by`, an allowlist
  `search_fields` in the controller), search input, other text inputs, selection filters; a From/To date range sits
  at the right end of the first desktop row (only where dates matter). Extra selects wrap to the next rows. The final
  row is `partials/pagination.ejs`, included inside the GET form: pagination (+ record count) on the left, a compact
  (not full-width) Apply on the right. Pagination links keep the applied filters; Apply has no `page` field, so it
  resets to page 1. Server-side filtering and pagination (20 per page). No large headings or decorative cards.
  Add/edit/detail pages are separate pages registered as hidden "additional" menus. Hide actions the admin is not
  granted (`allowed_urls`), but the server is the authority.
- For form fields that select multiple database records, render a native multiple select with `js_record_multiselect` and pass `use_select2: true` to the view. Use record IDs as option values. The shared Select2 setup handles search, removable selections and both admin themes.
- Admin theme (founder, 2026-12-08): navy/white/green operational palette as CSS variables in `public/css/origin.css`
  (navy #0B2863, action green #198754, page #F3F6FC, table head #EDF1F7, border #DEE2E6, icons #8DA0BF, text
  #344054, active #EAF2FF) with a `[data-bs-theme="dark"]` override. The forest/leaf ORIGIN brand tokens
  (`shared/constants/brand.js`) are for customer app, driver app, website and marketing only. Pages use
  `partials/layout_start.ejs` / `layout_end.ejs`; sidebar icons come from `public/images/icons.svg` (`menu.icon`
  = symbol name without `i-`).
- Quantities: products store `minimum_qty_base`, `increment_qty_base`, `low_stock_threshold_base` as integers in the
  unit's base unit (grams for WEIGHT, pieces for COUNT). Units: COUNT ⇒ base `piece`, no decimals; WEIGHT ⇒ base
  `gram`; `conversion_factor` = base units per selling unit. `app.locals.format_qty` (display-only) shows the selling
  unit: 500 g of a KG product = "0.5 KG". A product's selling unit cannot change once it has prices.
- Country → Operational Region → City → District. A warehouse belongs to a district, and Warehouse → Storage Zone → Inventory Batch. Countries and regions come from admin configuration. Derive operational country and region fields from validated parents. A city's assigned geography changes only through an approved migration. Categories, units and products remain global. Prices remain city-specific. Suppliers can serve cities in multiple regions, and only global admins can modify shared supplier master data.
- Each city starts with an empty embedded `storage_types` array. Admins add names and set active status on the city form. Storage zones reference the type’s ObjectId. Disabling a type blocks new assignments, and types used by existing zones can only be disabled. Warehouse and storage zone codes use independent atomic MongoDB counters and the formats `WRH-N` and `STR-N`.
- Nodemon runs only in development. Admin watches `admin/` and `shared/`, including EJS and CSS. The API watches `app/` and `shared/`. Normal development shutdown uses `SIGTERM`.
- Prices (`product_prices`): one row per product × city × `price_type` (RETAIL, WHOLESALE; CONTRACT later) × validity
  period; `amount_cents` integer USD per selling unit; `effective_from` inclusive, `effective_to` exclusive or null.
  Rows are never deleted or re-priced; a change closes the covering row and inserts a new one, in a transaction that
  first bumps `products.price_revision` (serializes concurrent changes). The current price is always read through
  `get_current_prices` — no cached price fields on products. Line totals: `calculate_line_total_cents` (qty_base ×
  price ÷ conversion_factor, rounded once, half up). Resolve prices with the selected city. Display missing prices as Not Set. Future orders must snapshot prices.
- Procurement charge operations store `0` for Add and `1` for Deduct. Methods use `0` Manual, `1` Fixed, `2` Percentage. Supplier types and purchase statuses also store integer codes from `shared/constants/procurement.js`. Admin forms display names.
- Procurement defaults live in each city. The server validates the configuration revision and applies dynamic charges in integer cents or basis points. Percentages use the item subtotal and round half up. Required manual amounts need an explicit entry. Fixed and percentage overrides require city permission and the corresponding admin menu grant. Confirmed amounts remain historical. Drafts require review after settings changes.
- Purchase item estimates use the product’s base units. Identical units and compatible weight units convert automatically. Other purchases can include an optional quantity per purchase unit. Estimates do not affect item costs or stock, and the items summary counts lines without adding unlike quantities.
- Purchase confirmation and cancellation are revision-checked and transactional with the activity log. Purchases create no stock. Authorized receiving records package or purchase-unit fulfillment separately from actual base-unit stock, which may differ from the estimate. Confirmed receipts are immutable through the admin UI.
- Receiving writes the receipt, per-item totals and purchase status, accepted and held batches, one movement per batch, and audit entries in one MongoDB transaction. It checks the purchase revision and uses a unique idempotency key per purchase. Rejected quantities stay on the receipt. City storage types govern new assignments. Batch quality and lifecycle, location status and expiry govern availability. Held stock is unavailable even when stored in a zone shared with accepted stock.
- Acquisition costs use the confirmed purchase snapshots and cumulative integer-cent allocation. The final receipt reconciles each line's total. Receipt costs distinguish accepted, held and rejected quantities. Receipt discrepancies record an explanation and leave financial reconciliation for later.
- Inventory Settings live in Edit City. Adjustment and wastage reasons start empty, retain their IDs, and can be disabled when they have been used. Inventory actions use the batch's region and verified location. Sub Admins need each list, action, or detail grant separately.
- Confirmed adjustments, wastage, quality inspections and same-warehouse transfers write immutable operation history, batch changes, movements, and audit events in one transaction. Validate the batch revision and use a per-batch idempotency key. Keep count quantities whole, store weight in whole grams, and keep all costs in cents. Positive adjustments require a stated total added value and valuation basis. Allocate removals, transfers and quality releases from remaining cost proportionally with half-up rounding. The final removal allocates the entire remaining cost.
- Disposed stock leaves physical stock. Inspection rejections stay held until disposed of through Wastage. Quality releases and partial transfers link destination segments to their source batch and preserve purchase and receiving references. Whole-batch transfers keep the batch ID. Expiry is derived from the city time zone and begins at midnight after the expiry date. FEFO uses accepted, eligible unreserved stock and includes undated stock only when `allow_no_expiry` is enabled for the product.
- Customer types are embedded in each city (`customer_types`: name, PERSONAL or BUSINESS classification, active) and start empty. Customers reference the type's ObjectId and copy its classification on the server. A used type can be disabled or renamed, but not removed or reclassified. Inactive types are not offered for new customers.
- Customers use `CUS-N`. `normalized_phone` (E.164) is unique across all countries and regions. The country's `phone_code` completes local numbers. A phone conflict returns a generic message that reveals nothing about the other customer. Admin registration never verifies a phone, and changing the phone clears verification. Business customers require a business name. Registration creates no credit, contract or special price.
- A customer cannot move to another region through the admin form, and cannot change city once they have addresses. Cross-region reassignment needs a future approved workflow.
- Districts (`DST-N`) belong to one city, which never changes. Names are unique per city. A district used by an active route or warehouse cannot be deactivated. Warehouses and customer addresses need a district of their own city. Old records without one are listed by `npm run districts:report` and assigned by an admin, never guessed.
- Addresses (`ADR-N`) take their country, region and city from the customer. Address actions check both the address ID and its `customer_id`. A customer with active addresses has exactly one default, protected by a partial unique index and a write to the customer in the same transaction. Deactivating the default promotes the oldest active address.
- GeoJSON order is always `[longitude, latitude]`. Forms show latitude first. Address coordinates are optional. Delivery zones (`DLZ-N`) are deferred: their page is hidden from the sidebar, and the records, routes and grants stay. They are single-ring polygons. Active zones in a city may share edges but cannot overlap. A location on a shared edge belongs to the zone created first.
- Delivery prices come from `delivery_routes`: one directional row per city, source district and destination district, in integer cents and the city's currency. The source is the warehouse district and the destination is the address district. Reverse routes are separate. Without an active route, delivery is unavailable and no default fee applies. There is no minimum order or free-delivery threshold. A route change writes to the city, so it conflicts with a concurrent confirmation.
- Zone prices no longer affect orders. `shared/services/delivery.js` still detects zones for addresses with coordinates and re-detects them when a zone changes.
- Customer orders (`ORD-N`, `customer_orders`) are ONE_TIME orders created by admins. Statuses are 0 Draft, 1 Confirmed and 2 Cancelled. Drafts reserve nothing. Confirmed orders cannot be edited, and orders are never deleted. Prices are the current RETAIL city prices.
- `shared/services/customer_order.js` is the only source for order quotes, reservations and releases. The quote hash covers the customer, address, route, warehouse, items, prices, fee and total. When no warehouse is submitted, the only active warehouse with a district in the customer's city is used. With several, the admin chooses. Orders snapshot the route districts and fee. Older orders keep `zone_snapshot`. Confirmation rebuilds the quote in its transaction, and a different hash returns `QUOTE_CHANGED` for review.
- Confirmation reserves every line from one warehouse in FEFO order, or nothing. It changes `reserved_quantity_base` and `revision`, never physical stock or cost, and writes to every record the quote used so concurrent changes conflict. Cancellation releases exactly the saved allocations and keeps them as history. Release works for held or expired batches without making them saleable.
- `stock_movements` is the only stock ledger. Types 8 Reserve and 9 Release Reservation use `reference_type: 'customer_order'` and record the reserved quantity before and after. For each batch, `reserved_quantity_base` equals the allocations of confirmed orders and the ledger total.
- Draft, confirm and cancel store an idempotency key. The same key and content returns the first result. A different content returns `KEY_REUSED`.
- Customer activity logs mask phones and record which personal fields changed, never names, addresses or coordinates.
- Maps use Leaflet from `/vendor/leaflet` with `MAP_TILE_URL` and `MAP_ATTRIBUTION`. Pages opt in with `use_map: true`. Only the hidden zone pages use a map. Map centers come from Edit City.
- New filenames, DB fields and JS functions use `snake_case`.
- Money in integer cents; quantities in integer base units (grams or pieces). Never floats for money.
- UTC timestamps; business schedules in `APP_TIMEZONE` (Africa/Mogadishu).
- API envelope: `{success:true,data,meta}` / `{success:false,error:{code,message,fields},request_id}`.
- Endpoint logic lives in the controller (see Coding standards); only cross-process critical rules go to `shared/services/`.

## Current layout

- `admin/` — admin server (:3001). `create_admin_app.js` builds the app (testable); `index.js` connects and listens.
  `routes/admin.js` registers `/login` (public), then `app.use(require_admin)`, then dashboard/logout, admin
  management and activity logs; `routes/{menu,category,unit,warehouse,storage_zone,product,product_price}.js` are
  registered after it, so they are protected too. Controllers: `admin_controller.js` (login, dashboard, admins,
  activity logs), `menu_controller.js`, `category_controller.js`, `unit_controller.js`, `warehouse_controller.js`,
  `storage_zone_controller.js`, `product_controller.js`, `product_price_controller.js`. Business modules (categories …
  prices) are grantable to a Sub Admin; admin/menu management stays type 0 only. Price changes need their own grant
  (`/update_product_price`); viewing products or prices does not grant it.
  `middleware/auth.js`: `csrf_protect`, `require_admin` (session, menu access, sidebar tree, session permission
  snapshot), `require_general_admin` (type 0 only), `action_routes` (AJAX/action endpoint → menu URL that grants it).
  Views: `views/pages/` (login, dashboard, error), `views/admin/` (admin_list, add_admin, activity_logs),
  `views/menu/`, `views/category/`, `views/unit/`, `views/warehouse/`, `views/storage_zone/` (`<x>_list`, `add_<x>`),
  `views/product/` (product_list, add_product, product_details), `views/product_price/` (product_price_list,
  update_product_price, product_price_history), partials
  `{head,topbar,sidebar,foot,pagination,layout_start,layout_end}.ejs`. `public/js/theme.js` (in `<head>`) applies the
  saved light/dark theme and sidebar state from localStorage. Forms post a hidden
  `_csrf` field, jQuery AJAX sends `X-CSRF-Token`; all page JS lives in `public/js/admin.js` (CSP: no inline scripts).
- Type 0 is Global General Admin only when `can_view_all_regions` is true and both geography references are null. A Regional Admin is type 0 with a valid active assigned country and region. They manage that region's business records and Sub Admins. Type 1 is a Sub Admin with the same geographical restrictions plus visible and hidden menu grants. Global-only mutations cover catalog, geographic definitions and menus. Authentication reloads MongoDB permissions on each request and rejects missing or inactive assignments. The session stores a snapshot. Apply mandatory geographical predicates before pagination or aggregation through the shared model middleware. Record pages use hidden-ID POST forms with CSRF.
- Every admin/menu/master-data/product/price change writes an `activity_logs` entry (actor, action, target, before/after, request ID); never
  passwords, hashes, tokens or session data. A transactional guard protects the last active Global General Admin.
- `shared/models/` — `admin.js`, `menu.js`, `activity_log.js`, `category.js`, `unit.js`, `warehouse.js`,
  `storage_zone.js`, `product.js`, `product_price.js`, `city.js`, `supplier.js` and `purchase_order.js`. `shared/services/pricing.js` — `get_current_prices`,
  `calculate_line_total_cents`. `scripts/seed/seed_admin.js` — one-time first type 0
  admin + indexes. `scripts/seed/seed_menus.js` — idempotent initial menus + indexes (exports `seed_menus` for tests). `scripts/seed/seed_master_data.js` —
  idempotent Fruits, Vegetables, PCS, KG + catalog and price indexes (exports `seed_master_data`).
- `app/` — customer + provider API (:3002). Same split: `create_api_app.js` / `index.js`.
- `shared/config/` — env validation, logger, Mongo and Redis connections.
- `shared/utils/` — health router, request ID, server start/shutdown, `business_time.js` (business-zone date/time
  input ⇄ UTC). `shared/constants/brand.js` — brand tokens.
- `tests/unit`, `tests/integration` — `node:test` + supertest.
- `admin/controllers/customer_controller.js` and `delivery_zone_controller.js` hold Day 10, with models `customer.js`, `customer_address.js` and `delivery_zone.js`, plus `shared/utils/phone.js` and `shared/utils/geo.js`.
- `admin/controllers/district_controller.js` and `delivery_route_controller.js` hold Day 11.1, with `shared/models/district.js` and `delivery_route.js`.
- `admin/controllers/customer_order_controller.js` holds Day 11, with `shared/models/customer_order.js`, `shared/services/customer_order.js` and `views/customer_order/`.
- Never import one server's `index.js` from another; share code through `shared/`.

## Commands

- `npm run dev:admin` / `npm run dev:api`
- `npm run seed:admin -- --email <email> --name "<name>"` (password from `ADMIN_SEED_PASSWORD`)
- `npm run seed:menus` (idempotent: inserts missing initial menus only)
- `npm run seed:master_data` (idempotent: Mogadishu, Fruits, Vegetables, PCS, KG and business indexes)
- `npm run seed:demo -- --database <name>` creates fictional demo records through the running admin server. It needs `NODE_ENV=development` and the exact database name. Use `--stage setup|districts|purchases|receipts|customers|orders` for one part and `--verify` to list the records. The generated password is in the ignored `.env.demo`.
- `npm run storage:migrate` previews conversion of saved city storage types and legacy zone references to ObjectIds. `--codes` previews the separate legacy renumbering.
- `npm run city:backfill` reports legacy warehouse and price records and old global price indexes. See the README for rollout flags.
- `npm run regions:migrate` reports geography and relationships. Existing global bootstrap and city-to-region assignments require an approved manifest and an explicit apply. See the README for the rollout order.
- `npm run districts:report` is read-only. It lists warehouses, customer addresses and draft orders that still need a district.
- For Day 09, `npm run seed:master_data -- --indexes-only` installs the operation and movement indexes and replaces the receiving batch index with segment-aware uniqueness. Run `npm run seed:menus` for the new Inventory grants.
- `npm test` · `npm run lint` (DB tests use `TEST_MONGO_URI` or the `organic_test` database, never `organic`; test
  files run one at a time because they share that database)
