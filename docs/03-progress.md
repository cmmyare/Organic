# Progress

Status values: NOT STARTED · IN PROGRESS · BLOCKED · DONE (DONE requires acceptance evidence).

| Date | Task | Status | Commit / tests | Blockers / next step |
|---|---|---|---|---|
| 2026-11-25 | 01 Foundation | DONE | 6db1399 + simplification; 29/29 tests, lint clean, live Atlas `organic` ready on both servers | — |
| 2026-11-27 | 02 Auth | DONE | 40/40 tests, lint clean; founder signed in live (hosted Redis, `seed:admin`), dashboard shows mongo ✓ session_redis ✓ | Nov 28 · Part 03 RBAC |
| 2026-12-07 | 03 Admin management & dynamic menus | DONE | 55/55 tests, lint clean; not committed (founder review first) | Founder: `seed:menus` on dev DB, manual browser check, then commit |
| 2026-12-08 | Admin redesign + 04 Master data (mandatory) | DONE | 67/67 tests, lint clean; browser-checked on `organic_test`; not committed | Founder review → `seed:menus`, `seed:master_data` on dev DB → commit |
| 2026-12-08 | 05 Products (stretch) | IN PROGRESS | Started Dec 08 (67/67); finished Dec 09, see next row | — |
| 2026-12-09 | 05 Products (completed) + 06 Pricing + coding/filter standards | IN REVIEW | 84/84 tests (twice); lint clean; not committed | Founder review → `seed:menus`, `seed:master_data` on dev DB → commit. Image upload BLOCKED (no S3 credentials) |

| 2026-12-10 | 07 Cities, city pricing, suppliers and purchase orders | IN REVIEW | 94/94 tests on an isolated MongoDB replica set, lint clean | Existing database rollout pending. |
| 2026-12-25 | 10 Customers, addresses and delivery zones | IN REVIEW | 143/143 tests on an isolated MongoDB replica set, lint clean, demo data verified; e7148eb | Old price index rollout pending. |
| 2026-12-25 | 11 Customer orders and stock reservations | IN REVIEW | 157/157 tests on isolated MongoDB databases, lint clean, 23/23 live checks, demo data verified; not committed | Founder review, then commit. Day 12 Fulfillment needs approval. |
| 2026-12-26 | 11.1 Districts, delivery routes and simpler orders | IN REVIEW | 166/166 tests on isolated MongoDB databases, lint clean, 21/21 live checks, demo data verified; not committed | Founder: assign districts to WRH-1 and WRH-2, review, then commit. |

---

## 2026-12-26 · Day 11.1 districts, delivery routes and simpler orders · IN REVIEW

Built on commit `911ce56`. The changes are uncommitted.

### Built

- Districts and Delivery Routes pages, 6 menus, and models `districts` and `delivery_routes`. Delivery Zones is hidden from the sidebar, and its 4 records are unchanged.
- `district_id` on warehouses and customer addresses. Address coordinates are optional, and the address form has no map.
- Orders use the route fee, snapshot the route, and choose the warehouse automatically when only one is eligible.
- `npm run districts:report` lists records without a district. Demo stage `districts` in `seed_demo.js`.

### Results

- 166/166 tests, including the new `delivery_routes.test.js`. Browser and database checks on `organic`: 21/21.
- A before/after comparison of `organic`: no record was lost, and ORD-1 to ORD-7 are unchanged. Districts were assigned only to demo warehouses and demo addresses.

### Open

- WRH-1, WRH-2, ADR-8 and ADR-9 have no district. An admin must choose them.
- The admin server lost its Atlas connection several times between 14:48 and 14:52 UTC on 2026-12-26, and two saves returned an error without writing. The cause is unknown. A later one-minute check found no failures.
- The old global price indexes in `organic` still prevent pricing one product in two cities.

## 2026-12-25 · Day 11 customer orders and stock reservations · IN REVIEW

Built on commit `e7148eb`. Baseline before the work: 143/143 tests, lint clean. The changes are uncommitted.

### Built

- Order list, add/edit form, details, final-quote confirmation and cancellation. 7 menus (Orders parent and 6 pages or grants).
- Model `customer_orders` with embedded items and batch allocations. Unique `unique_id` and `created_by + draft_key`. Indexes by region, city, warehouse, customer, status and date.
- `shared/services/customer_order.js`: quote, FEFO reservation and release. `stock_movements` gained types 8 Reserve and 9 Release Reservation with the reserved quantity before and after.
- `select_fefo_batches` accepts several products, and `get_current_prices` accepts a session.
- Movement and batch pages show reservations without a physical change. Demo stage `orders` in `seed_demo.js`, and reconciliation in `--verify`.

### Results

- `tests/integration/customer_orders.test.js`: 14 tests cover O01–O18, including races and forced rollbacks. O19: 157/157 tests, lint clean.
- Live HTTP checks on `organic`: 23/23. Chrome: create, stale quote, confirm, cancel, edit, dark and mobile views.
- Demo: ORD-1 and ORD-5 drafts, ORD-2 and ORD-3 confirmed, ORD-4, ORD-6 and ORD-7 cancelled. Reserved stock matches the orders and the ledger.

### Open

- A quote takes about 2.5 seconds on the remote Atlas database (about 0.18 seconds per query).
- The old global price indexes in `organic` still prevent pricing one product in two cities. The Day 11 demo uses separate products per city.

## 2026-12-25 · Day 10 customers, addresses and delivery zones · IN REVIEW

Originally planned for 2026-12-15 and restarted on 2026-12-25. The original Dec 15 local work is unavailable. This is a rebuild on commit `7689a54`. The changes are uncommitted and wait for founder approval, so no Day 10 commit exists yet.

### Built

- City customer types and map center in Edit City.
- Customer list, registration, editing, status and details. Address list, form, default and status. Delivery zone list, map form, status, details and location check.
- Models and indexes: `customers` (unique `unique_id`, unique `normalized_phone`, regional indexes), `customer_addresses` (one default per customer, 2dsphere) and `delivery_zones` (unique name per city, 2dsphere).
- 13 menus. Demo seed `scripts/seed/seed_demo.js`.

### Fixed before Day 10

- `npm run city:backfill -- --apply` and the master data seed looked for Mogadishu by code `MGQ`. The development database uses `MQ`, so the backfill failed. Both now find the city by name. A regression test covers the seed.

### Verification

- Baseline before changes: 117 of 117 tests passed. After Day 10: 143 of 143 passed. Lint is clean.
- Day 09 on the `organic` demo database: receiving, adjustments, wastage, quality hold and release, expiry, FEFO and regional access were checked against stored balances. Final stock: mango 100 PCS, potato 95 KG and 95 KG released from hold, expiry fixtures 20, 30 and 50 PCS.
- Day 10 on the `organic` demo database: customer types, a zone, two customers, two addresses and a default switch were created in the browser. 33 of 33 HTTP and database checks passed.

### Open

- The old global price indexes still exist in `organic`, so pricing one product in a second city returns a conflict. The fix is `npm run city:backfill -- --apply`. It waits for founder approval.
- An accepted batch cannot be placed on hold later. Stock can be held only at receiving.
- An unexpected server error on an AJAX route returns an HTML page instead of the JSON envelope. This predates Day 10.

## 2026-12-14 · Day 09 regional inventory operations

Planned and implemented December 14, 2026. Verified in the isolated test environment on December 14. Configured development database rollout awaits the two commands in the README. No changes were applied to the configured database.

Edit City now saves adjustment and wastage reasons, expiry warning days, and notes requirements with the city. Referenced reasons retain their IDs and can be disabled. The Product form exposes the explicit policy for selling undated inventory and defaults it to off. Inventory includes separate lists and authorized hidden forms for adjustments, wastage, inspections and same-warehouse transfers, along with expiry and movement histories. Confirmations commit batch quantities and cost, operation and movement history, and audit entries together. Existing regional filters also apply to lists, detail pages, and mutations.

### Files and indexes

- Added `admin/controllers/inventory_operation_controller.js` and the `operation_form.ejs`, `history_list.ejs` and `history_details.ejs` views in `admin/views/inventory/`. Updated the inventory routes and existing list and detail views, City and Product forms and controllers, shared admin JavaScript and view formatting and navigation, and menu authorization.
- Added `shared/models/inventory_operation.js` and `shared/services/inventory.js`. Updated the City, Product, Inventory Batch, Stock Movement and Activity Log models and the Stock Receipt controller. Batch uniqueness includes the source operation so linked segments retain their receipt item IDs. The operations collection enforces unique public IDs and per-batch idempotency keys. It indexes city reasons and regional history. Stock Movements continue to enforce unique batch, type and reference combinations and have date-ordered list indexes.
- Updated `scripts/seed/seed_master_data.js`, `scripts/seed/seed_menus.js` and `scripts/seed/migrate_regions.js`. The index seed builds the new batch uniqueness index before retiring the older one. The menu seed adds six visible Inventory menus and nine separate hidden grants. The geography migration accepts historical movement zones within the same warehouse after a full-batch transfer.
- Added `tests/integration/inventory_operations.test.js`. Updated the receiving fixture to opt in to undated stock and the admin menu test to assert the new menu totals. Updated `CLAUDE.md`, `README.md` and the master specification and development plan.

### Verification

The baseline suite passed 110 tests. The completed suite passed 117 tests on the local replica set, and lint and the Git whitespace check passed. Integration tests covered the 50 → 45 → 43 PCS sequence and split into 23 and 20 PCS, cost reconciliation, quality release and disposal, whole grams, expiry boundaries, FEFO order, regional permissions, CSRF, concurrent updates and transaction rollback. Headless Edge verified editing and reloading city reasons, multiple rows, active switches, row removal, dark mode, the $3.00 wastage estimate, and confirmation details on a plain POST URL.

## 2026-12-13 · Day 08.1 country, region and regional administration

Implemented Country and Operational Region management, geography-aware city and admin forms, and regional authorization for suppliers, warehouses, zones, pricing, purchases, receiving, inventory, and audit history. Geographic assignments use validated parents. Regional administrators can manage their own Sub Admins. Only Global General Admins manage geographic definitions, global menus, and catalog structure.

### Files and indexes

- Added `shared/models/country.js`, `shared/models/region.js` and `shared/utils/regional_scope.js`. Country indexes enforce unique country codes, public IDs and names. Region indexes enforce unique public IDs and country-scoped codes and names.
- Updated the Admin, City, Warehouse, Storage Zone, Product Price, Purchase Order, Stock Receipt, Inventory Batch, Stock Movement, Supplier, and Activity Log models. Supplier access uses its existing supply cities. Operational indexes start with region and follow the list's principal sort or location key.
- Added `admin/controllers/geography_controller.js`, `admin/routes/geography.js`, `admin/middleware/geography.js`, the Country and Region views under `admin/views/geography/`, and the shared geography form and filter partials. Updated auth, admin forms, business controllers and list views, and the admin browser script. Added hidden-ID POST navigation for city, supplier, product detail and price editor forms.
- Updated menu, first-admin and index seeding. Added `scripts/seed/migrate_regions.js` and `regions:migrate`. Added `tests/integration/regional.test.js` and a shared integration geography fixture. Updated existing integration fixtures for required geographic assignments.

### Existing database review

The read-only inspection of `organic` found zero countries and regions, two cities, one active type-0 administrator, two warehouses, five zones, one supplier, two product prices, one purchase, one stock receipt, one batch, one stock movement, and 43 activity logs. WRH-1 belongs to Mogadishu and WRH-2 belongs to Gaalkacyo. Explicitly approve `admin@origin.com` for global bootstrap and approve a region for each city. Both existing prices lack a city reference and require separate confirmation. Global or ambiguous historical audit records stay global. Development data, menus, and assignments await the approved rollout.

The baseline passed 107 tests. The completed suite passed all 110 tests, including cross-region requests, dropdowns, shared suppliers, receiving, and session revocation. Lint and diff checks passed. Chrome verified dependent location dropdowns, global and regional administrator forms, hidden-ID POST details, and Stock Overview isolation. Applying the migration twice on an isolated copy verified that operational IDs, quantities, money, and source references were preserved and that the second apply made no changes. Day 09 awaits rollout review.

## 2026-12-11 · Day 08 stock receiving and inventory

**Status: Complete.** The six Day 08 menus and three collection index sets were installed and verified on the configured `organic` development database. Receipt transactions were exercised on an isolated MongoDB replica set.

Receipts record the purchase units delivered separately from the actual quantities accepted, held or rejected. The administrator explains variances and quality discrepancies before confirmation. A purchase moves to Partially Received or Received based on the purchase units outstanding. A receipt makes cancellation unavailable, and its historical costs and quality notes remain readable.

Three indexed collections store receipts, batches and movements. A MongoDB transaction writes the confirmed receipt, separate accepted and held batches, one movement per batch, purchase totals and status, and activity logs. A unique per-purchase idempotency key returns the same receipt on retry, and a revision check prevents stale confirmations. Stock Overview derives on-hand and available quantities from actual batches.

Files added:

- `shared/models/`: `stock_receipt.js`, `inventory_batch.js`, `stock_movement.js`
- `admin/controllers/`: `stock_receipt_controller.js`, `inventory_controller.js`. `admin/routes/`: `stock_receipt.js`, `inventory.js`
- `admin/views/stock_receipt/`: `receive_stock.ejs`, `stock_receipt_list.ejs`, `stock_receipt_details.ejs`. `admin/views/inventory/`: `inventory_list.ejs`, `inventory_batch_details.ejs`
- `admin/views/partials/`: `receiving_dates.ejs`, `stock_record_action.ejs`
- `tests/integration/receiving.test.js`

Files updated:

- `admin/controllers/`: `purchase_order_controller.js`, `product_controller.js`, `storage_zone_controller.js`
- `admin/views/purchase_order/`: `purchase_order_list.ejs`, `purchase_order_details.ejs`. Also `admin/views/product/add_product.ejs` and `admin/views/partials/list_select.ejs`
- `admin/create_admin_app.js`, `admin/middleware/auth.js`, `admin/public/js/admin.js`
- `shared/models/purchase_order.js`, `shared/models/activity_log.js`, `shared/config/logger.js`
- `scripts/seed/seed_master_data.js`, `scripts/seed/seed_menus.js`, `tests/integration/admin_management.test.js`, `tests/integration/catalog.test.js`
- `README.md`, `CLAUDE.md`, `docs/01-master-spec.md`, `docs/03-progress.md`

Baseline: 102 tests and lint passed. Final: 107 tests and lint passed, including rollback on movement failure and duplicate and competing receiving submissions. Chrome verified the 3-box then 2-box Mango example, held and rejected quantities, protected POST navigation, duplicate-click prevention, Stock Overview and batch drill-down, and the 25.235 KG Potato receipt. Stock adjustments, hold release, wastage, transfers, refunds, payments, order reservations, FEFO allocation, schedules and mobile APIs remain later work.

## 2026-12-11 · Purchase IDs and navigation

New orders use an independent `PU-N` counter in the purchase transaction. Edit and confirmation preserve the ID. Purchase details, edit, confirmation preview, and supplier purchase history open through CSRF-protected POST forms. The configured database preview found one legacy purchase eligible for `PU-1`. The migration was applied twice on a test database and left the configured purchase untouched.

All 102 tests and lint passed. Chrome verified clean addresses through save, edit, confirmation, cancellation, and supplier history filtering and pagination.

## 2026-12-11 · Purchase Items table and estimates

Add and Edit Purchase Order use a compact table with searchable products, unit labels, inline estimates and a separate item count and subtotal. The item schema snapshots the selling unit and stores optional per-unit and inventory estimates in base units. The server validates quantities and calculates costs independently. Existing orders retain their snapshots.

The purchase order forms, styles and script, purchase controller and model, shared Select2 opt-in and procurement tests were updated. All 101 tests and lint passed. Chrome verified package and weight conversions, input resets, reopening a saved draft, charge totals, dark mode and horizontal scrolling.

## 2026-12-11 · Supplier Supply Cities picker

Add and Edit Supplier use a searchable Select2 multiselect. Selections are removable, and assigned cities load when editing. The server validates and deduplicates `city_ids`, which purchase order eligibility uses. The shared control supports both admin themes and is documented in CLAUDE.md. All 98 tests and lint passed. Chrome verified search, keeping the dropdown open, tag removal, saving and reopening the supplier, and both themes.

## 2026-12-11 · Simplified city storage types

The city form saves storage type names and active switches with the city. Newly created cities start with an empty list. Storage zones reference a type by ObjectId, which stays the same after renaming or disabling the type. Removing a type used by a zone is blocked.

The dry run found zero records to convert in the configured development database. On an isolated replica set the migration converted a matching legacy reference, preserved the disabled state and warehouse relationship, and left an unmatched reference for review. All 97 tests and lint passed. Chrome verified three rows saved in one request, preserved active switches after reopening, and loaded only active ObjectIds after selecting a warehouse.

## 2026-12-11 · City storage settings and automatic codes

City storage settings and warehouse-specific zone choices are implemented. Existing zones can retain a disabled type, and administrators can filter historical zones by that type. Warehouse and zone codes use independent atomic counters and remain stable on edit.

Changes are in the City, Warehouse and Storage Zone controllers, forms and models, the protected storage-types AJAX route, the storage migration and the Nodemon development scripts.

The read-only development database report found no city, warehouse or zone records to migrate. Application relationships use MongoDB IDs. An isolated migration test covered an existing counter, duplicate legacy zone codes, preserved ObjectIds and settings, and a second run with zero changes. Applying changes to the configured database requires approval.

Baseline `npm test` passed 94/94. The feature suite passed 96/96, and `npm run lint` passed. Nodemon was verified on both processes with separate admin and API file changes and a shared-file change. Both servers completed graceful shutdown and restarted without port conflicts. Chrome verified adding a custom type, hiding a disabled type, clearing the selected type on warehouse changes, handling a city with no enabled types, and creating `STR-1`.

## 2026-12-11 · Bilingual name fields

Cities and categories now use case-insensitive unique indexes on `name_en` and `name_so`. The migration dry run found two category records with legacy fields and no affected city records in the configured database. Menu registration uses `npm run seed:menus`. The migration and menu seed were both verified for repeat runs on an isolated replica set. All 94 tests passed, and lint passed.

## 2026-12-10 · Day 07 Cities and procurement

- Added city management, independent charge settings, warehouse city references, city-scoped prices, supplier management and purchase history. The MongoDB menu seed registers Settings → Cities and Procurement → Suppliers and Purchase Orders. Hidden grants control editing, details, confirmation, cancellation and charge overrides.
- Charges store Add as `0` and Deduct as `1`. Methods, supplier types and purchase statuses also use numeric codes. Admins see labels. Purchase totals use integer cents and basis points, with snapshots of the product, unit, cost and applied charges. Drafts require review after city settings change. Creating and confirming purchases has no inventory or selling-price side effects.
- The new `cities` collection has unique ID, code and bilingual name indexes. `suppliers` indexes the unique ID and operating-city eligibility. `purchase_orders` indexes the unique ID and order number, purchase date, city/date and supplier/date. `warehouses` adds a city/active/name index. `product_prices` uses city-scoped unique start-time and open-price indexes and a city/type/start-time lookup index.
- Implementation files are in the city, supplier and purchase order routes, controllers and EJS views. Warehouse and product pricing controllers, catalog price views, the menu seed, permission middleware, activity log, models and integer purchase calculations were updated together.
- The configured database dry run reported one eligible warehouse (`MGQ-O1`), two unassigned prices (retail and wholesale for one product), and two legacy price indexes. No rollout writes were made. On an isolated replica set, the backfill preserved the price amount and effective dates, assigned the recognized warehouse, left an ambiguous warehouse for review, replaced the old indexes, and was idempotent.
- `npm test` passed all 94 tests using the isolated `organic_day7_test` replica-set database. `npm run lint` and `git diff --check` passed. Chrome smoke tests verified the live $149.20 total, AJAX draft save, preserved draft inputs and clearing incompatible selections on a city change. In dark mode, editing the city default required draft review and confirmed the new $154.20 total. See [README](../README.md#day-7-database-rollout) for routes, manual acceptance steps and migration flags.
- Day 08 receiving and inventory, customer orders, supplier payments, recurring orders, mobile APIs and fish operations are deferred.

## 2026-12-09 · Day 05 Products (completed) & Day 06 Pricing, permanent standards · IN REVIEW

Day 03 and Day 04 were manually tested and committed by the founder (7a90b49, 1ce20e1) and are marked DONE. Product
Management started on Dec 08 and was completed on Dec 09 (recorded on the actual date).

**Standards (permanent):** coding standards and the list/report filter layout are in CLAUDE.md and the decision log.

**Filter layout:** Admin List, Menu List, Activity Logs, Category, Unit, Warehouse, Storage Zone and Product lists now
have a search type selector (`search_by` allowlist), inputs first, selects next, date range at the right of the first
row (Activity Logs, Product Prices, Price History), and a final row with pagination (with ellipsis, filters kept) on
the left and a compact Apply on the right. Activity Logs gained a From/To date filter (Africa/Mogadishu days).

**Product Management (completed):** list columns Image, SKU, English Name, Somali Name, Category, Selling Unit, Minimum
Quantity, Retail Price, Wholesale Price (Not Set when missing), Status, Created At, Action (View Details, Edit, Update
Price, Price History, Activate/Deactivate — shown only when granted). Quantities display in the selling unit (500 g →
0.5 KG) with a live hint on the form. The selling unit is locked once a product has prices. Details page shows prices.
Image upload: BLOCKED (no S3-compatible credentials); products register without images; no fake upload.

**Pricing:** `product_prices` (RETAIL/WHOLESALE, integer USD cents per selling unit, validity periods, previous amount,
admin, reason). Pages: Product Prices (`/product_price_list`), Update Product Price (`/update_product_price`, product
chooser or `?id=`, confirmation dialog, % change preview), Price History (`/product_price_history`, read-only).
`/save_product_price` runs one transaction (price_revision bump → close covering row → insert → activity log).
Shared `shared/services/pricing.js`: `get_current_prices`, `calculate_line_total_cents`.

**New files:** `shared/models/product_price.js`, `shared/services/pricing.js`, `shared/utils/business_time.js`,
`admin/routes/product_price.js`, `admin/controllers/product_price_controller.js`,
`admin/views/product_price/{product_price_list,update_product_price,product_price_history}.ejs`,
`tests/integration/pricing.test.js`, `tests/unit/pricing.test.js`.

**Changed files:** all list views + list controllers (search type, layout), `partials/pagination.ejs`, `origin.css`,
`admin.js`, `create_admin_app.js` (`format_qty`, `format_money`, `timezone`, route registration),
`middleware/auth.js` (`/save_product_price` action route, `allowed_urls` for views), `product_controller.js`,
product views, `shared/models/{product,activity_log}.js` (`price_revision`, `product_price` log type),
`seed_menus.js` (+3 menus: 30 total, 17 hidden), `seed_master_data.js` (price indexes), tests, docs.

**Database:** new collection `product_prices`; indexes unique (`product_id, price_type, effective_from`), unique
partial (`product_id, price_type` where `effective_to` is null), (`created_at`). `products.price_revision` (default 0).

**Tests:** Baseline on a clean copy of HEAD: 66/67 (the timing-sensitive idle-session test failed once under slow Atlas latency). After: `npm test` 84/84 on two full runs (+4 unit tests for line totals and business time, +13 pricing integration tests: retail/wholesale creation, history, current vs scheduled, same-start/same-amount conflicts, 6 concurrent changes, invalid money, past dates, unit lock, Sub Admin grants, CSRF, activity log sanitization, standard filter layout on all 10 list pages). `npm run lint` clean. One earlier isolated run of the pricing file had a single HTTP 500 on a wholesale-only save that did not reproduce in four later runs; cause not identified (suspected transient Atlas transaction error) — watch for it. Browser-checked on `organic_test` (throwaway server): Product List layout, Update Price confirm dialog and save, Product Prices list, Price History in dark mode. Found and fixed: jQuery 4 has no `$.trim` (the confirm dialog did not open).

**Deferred:** contract prices, customer wholesale eligibility, order price snapshots, recurring quotes/notices,
inventory/order-history checks on unit changes, image upload (S3), procurement and stock.

 · Admin redesign, Day 04 master data, Day 05 products · IN REVIEW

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
- New collections + indexes: `categories` (unique bilingual names and `{is_active, sort_order}`; see the December 11 update for the current indexes), `units` (unique `code`), `warehouses` (unique `code`), `storage_zones` (unique `{warehouse_id, code}`), `products` (unique `sku`; `{category_id, is_active}`; `{selling_unit_id}`)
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
