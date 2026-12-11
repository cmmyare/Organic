# ORIGIN — Master Specification (v1.0, 25 Nov 2026)

Markdown copy of *ORIGIN Development Master Plan* (PDF). The PDF is the source document;
if they differ, ask the founder. Target: functional MVP by 31 Dec 2026.

## Implementation contract

Nodemon watches admin, API and shared source during development. Production continues to use the Node entry points.

Read this file and `docs/02-daily-plan.md` before coding. Work on exactly one daily task at a time.
Inspect existing code and tests first; propose the smallest change; implement, test, and update
`docs/03-progress.md`. Never claim tests passed without running them. Do not introduce a new framework or
change agreed business rules without approval. Stop on unresolved financial, authentication or inventory
decisions; use explicitly labelled sandbox adapters, never fake successful production payments.

## Non-negotiables

- Node.js / Express, JavaScript ES modules, MongoDB Atlas / Mongoose, EJS / Bootstrap 5 / jQuery AJAX.
- Single repository, two Express processes and one background worker. Admin `:3001`; customer + provider API `:3002` (configurable).
- Admin type 0 = full business access; type 1 = role menu grants + explicit individual overrides.
- Database-driven sidebar; every route enforces authorization independently. Redis session idle expiry 900 s, secure HTTP-only cookie, CSRF, session revocation on permission change. Never trust client permissions.
- Shared services own stock, prices, orders, payments; controllers are thin. **No floating-point money**: integer cents, integer grams/pieces; convert at boundaries. Mongo transactions for atomic inventory/order changes; durable idempotency keys and unique indexes.
- Single warehouse initially, one selling unit per SKU; batch tracking, quality review, expiry/wastage, FEFO picking. Do not reserve months of stock for recurring schedules.
- Phone OTP for customers; separate driver app, same API host. Somali and English. Never expose secrets, OTPs, tokens or payment credentials in logs.
- OpenAPI and Postman must match implementation. No endpoint complete without authorization, validation, error and success tests. Synthetic fixtures only.
- New filenames and DB fields `snake_case`; JS functions `snake_case`; ESM imports; UTC timestamps, `Africa/Mogadishu` for business schedules. Explicit enums, validation, structured errors, pagination. Small business modules.
- Before each commit: run tests, check diff, document migrations/indexes and open decisions. Never modify unrelated modules, deploy, or run destructive scripts without explicit approval.

## 01. Purpose and scope

ORIGIN sources vegetables and fruits from farmers, receives and stores them, and supplies households, hotels and
restaurants in Mogadishu. Customers shop once or set recurring deliveries. Commercial customers may have negotiated
prices and approved credit. Fish is future scope (separate cold chain). Founder owns admin, API and Figma; a colleague
owns the React Native CLI customer and driver apps after API + Figma handoff.

Stack: Express/ESM; MongoDB Atlas; Redis sessions + BullMQ; EJS/Bootstrap 5/jQuery AJAX; React Native CLI;
S3-compatible media; FCM + in-app notifications; Ubuntu/Nginx/PM2; Swagger/OpenAPI + Postman. English and Somali.
Single warehouse with warehouse IDs for expansion. Mobile money and COD; B2B prepaid and approved credit; zone fees;
current recurring prices with advance notification.

**MVP:** roles/menus, catalog, suppliers, receiving, inventory batches and waste, pricing, customers, zones, orders,
recurring schedules, basic contracts/credit, dispatch, payments and reconciliation, dashboard, mobile endpoints,
minimal two-app flow.
**Deferred:** route optimization, live map tracking, demand ML, multi-warehouse transfers, advanced accounting,
promotions, loyalty, supplier portal, fish. No live payment/OTP provider until credentials and specs exist; sandbox
adapters must be conspicuous.

## 02. Brand and interface system

> **Revised 2026-12-08 (founder):** the tokens below are the ORIGIN brand for the customer app, driver app, public
> website, packaging and marketing. The admin panel uses a separate navy/white/green operational theme (navy
> `#0B2863`, action green `#198754`, page `#F3F6FC`, white header/sidebar, table head `#EDF1F7`, border `#DEE2E6`,
> icons `#8DA0BF`, text `#344054`, active `#EAF2FF`) with light and dark modes. All admin sidebars are
> database-driven; every management list page uses the standard compact list layout (see CLAUDE.md).

Name ORIGIN; tagline *Quality begins at the source.*

| Token | Hex | Use |
|---|---|---|
| Forest | `#14532D` | primary; white on Forest for primary actions |
| Leaf | `#65A30D` | secondary accent |
| Harvest | `#F59E0B` | accent (not body text) |
| Cream | `#F8F7F2` | background |
| Charcoal | `#1F2937` | text |
| White | `#FFFFFF` | surface |
| Error | `#B91C1C` | |
| Info | `#1D4ED8` | |

System sans-serif (Inter if available); 14 px admin body, 16 px mobile; 8 px grid; 8 px radius; 44 px min touch target.
Logo: two leaves meeting at a stem above wordmark (provisional). Same tokens in EJS CSS and RN theme. Unit shown beside
price; no color-only statuses; keyboard-friendly forms; visible errors. Strings keyed by locale; USD with two decimals.

## 03. System architecture and repository

Admin browser → HTTPS → Nginx → Express admin :3001 → shared services → MongoDB Atlas / Redis / S3.
Apps → HTTPS → Nginx → Express API :3002 → same services. Worker consumes BullMQ jobs through shared services.
Only Nginx is public; Express binds localhost in production. Separate admin session auth and mobile bearer auth.
Queue Redis separate from session Redis, `noeviction`. No in-memory stock authority.

```
origin/
  CLAUDE.md  package.json  .env.example  ecosystem.config.cjs
  admin/   index.js  routes/ controllers/ middleware/  views/{layouts,partials,pages}/  public/{css,js,images}/
  app/     index.js  routes/v1/{customer,provider}/  controllers/ middleware/ validators/
  shared/  config/ models/ services/ repositories/ validators/ constants/ utils/ integrations/
  worker/index.js
  scripts/{seed,migrations}/
  tests/{unit,integration,e2e}/
  docs/ assets/ openapi/ postman/
```

> Founder decision (2026-11-25): this layout is the target shape. Folders and scripts are created progressively,
> only when a daily task needs them (see `CLAUDE.md`).

Scripts: `dev:admin`, `dev:api`, `dev:worker`, `seed`, `test`, `lint`, `start:admin`, `start:api`, `start:worker`.
Never import another server's entrypoint. Validate config on boot. Env keys: `ADMIN_PORT`, `API_PORT`, `MONGO_URI`,
`SESSION_REDIS_URL`, `QUEUE_REDIS_URL`, `SESSION_SECRET`, JWT keys, S3, FCM, OTP/payment adapter settings,
`APP_TIMEZONE`. Separate dev/staging/prod DBs, Redis prefixes, buckets. Pin versions with lockfile. Middleware:
helmet, express-session/connect-redis, express-rate-limit, a validation library, structured logging.

## 04. Administration, authentication and dynamic menus

> **Revised 2026-12-07 (founder, Day 03):** no roles, role collection, permission registry or deny overrides. Type 0 =
> Admin (all active menus); type 1 = Sub Admin with individually assigned menus only (`url_array` visible menus,
> `additional_url_array` hidden menus, both menu ObjectIds). Audit log collection is `activity_logs`. Where this
> section mentions roles, permission keys or `denied_menu_ids`, the revision wins (see decision log).

Type 0 sees all active menus and may perform all authorized actions (no bypass of invariants or audit). Type 1 sees
only active pages from roles or direct grants.

Collections: `admins`, `roles`, `menus`, `permissions`, `admin_sessions`, `audit_logs`.
- **admins**: `email_normalized` unique, `password_hash`, `type` 0/1, `role_ids`, `url_array`, `additional_url_array`, `denied_menu_ids`, `permission_overrides {key: boolean}`, `is_active`, `auth_version`, `permission_version`, `last_login_at`.
- **roles**: `name` unique, `menu_ids`, `permission_keys`, `status`, `version`.
- **menus**: `key` unique, `title_en`, `title_so`, `parent_menu` nullable, `url` nullable, `icon` (allowlisted), `sort_order`, `status` 0/1; groups vs leaf routes; reject cycles and unsafe URLs.
- **permissions**: `key` unique, `description`, `module`, `status`.

Effective menu = active union of role grants + `url_array` + `additional_url_array` − `denied_menu_ids`. Ancestors
included for navigation; an inactive ancestor hides descendants and blocks access. Effective permissions = active role
grants with individual boolean overrides; default deny. General admin bypasses only these permission checks.
Session stores userid, type, role_ids, session generation, permission_version, menu_array, additional_urls, effective
permission keys. Never accept a URL or ID from a request as authorization. Map route constants → stable menu keys and
operation permission keys; GET and mutations both protected; hidden/AJAX routes inherit a documented module
permission. Type 1 cannot change own grants or elevate. Protect the last active general admin. Bootstrap first admin
by one-time CLI seed with securely supplied secret; no default password.

Login: validate normalized email; rate limit by IP/account; Argon2id or bcrypt; generic invalid-credentials message;
regenerate session ID; load grants; redirect to allowed dashboard. `RedisStore({client, ttl: 900})`; cookie
`maxAge 900000`, `rolling: true`, `resave: false`, `saveUninitialized: false`, `httpOnly`, `secure` in production,
`sameSite: 'lax'`, trust proxy for the real Nginx hop. Test idle expiry. Distinct cookie name. Logout destroys
session and clears cookie; Redis outage fails closed. CSRF on all state changes incl. AJAX and login. Escaped EJS
output; allowlisted redirects/menu paths; no GET mutation; rate-limit privileged endpoints.

Every protected request: verify active admin and current auth/permission version; reject revoked sessions.
Role changes, menu disable and password reset revoke affected sessions. Middleware order:
authenticate → authorize route → authorize action → validate → controller → service → audit. Menu tree from
`res.locals`, never client-supplied. Audit: actor, action, target, timestamp, request ID, sanitized before/after,
outcome; never passwords, tokens, OTP, payment secrets. Append-only.

Pages: Login, Dashboard, Administration / Admins / Roles / Menus / Permission Registry / Audit Logs. Tests:
general/restricted access, direct URL, AJAX, role revocation, disabled account, CSRF, session fixation, idle timeout.
**Gate before business modules.**

## 05. Product catalog, units and pricing

> **Implemented 2026-12-08 (Day 04/05):** categories (case-insensitive uniqueness on `name_en` and `name_so`), units (`code`
> unique, COUNT/WEIGHT, `base_unit` piece/gram, integer `conversion_factor`), warehouses and storage zones (see §06),
> products (fields below; integer base quantities; minimum must be a multiple of the increment). Fish is not seeded.
> Image upload is blocked until S3 credentials exist. Prices, procurement and stock are not part of this stage.
>
> **Implemented 2026-12-09 (Day 05/06):** product management completed (search type, prices on the list, selling unit
> locked once priced, quantities shown in the selling unit). Pricing: `product_prices` rows per product ×
> `price_type` (RETAIL, WHOLESALE) × validity period (`effective_from` inclusive, `effective_to` exclusive/null),
> `amount_cents` USD per selling unit, `previous_amount_cents`, `changed_by`, `change_reason`. Changes insert into the
> timeline inside a transaction (no overlap, no deletes; scheduled prices don't affect today). Current price =
> `get_current_prices` (shared/services/pricing.js), the single source; no cached price on products. Line totals =
> `calculate_line_total_cents` (qty_base × cents ÷ conversion_factor, BigInt, rounded once half up): 3 mangoes × 50 =
> 150; 1500 g potato × 100/kg = 150. Pages: Product Prices, Update Product Price (confirm dialog), Price History.
> Permissions are menus (no `can_*` flags): `/update_product_price` is a separate hidden grant. Contract prices,
> customer eligibility for wholesale, and order snapshots come with §07–§09.

Categories Fruits, Vegetables (Fish inactive). Units PCS, KG, BUNCH, BOX, BAG, PACK; category never implies unit.
One selling unit per product; inventory base unit = grams for KG, integer count otherwise. Product: `name_en`,
`name_so`, `sku` (unique), category, photo, description, `selling_unit_id`, `minimum_qty_base`,
`increment_qty_base`, active, retail/recurring/B2B eligibility, `low_stock_threshold_base`, storage guidance.
Don't change base unit after history without migration. Deactivate, never delete.
Examples (not market prices): mango $0.50/piece step 1; potato $1/kg step 500 g.
ORIGIN operates by city. Categories, units and the product catalog are global. A single product can have separate retail and wholesale prices in each city. Warehouses reference their operating city, which storage zones inherit.

Prices: retail/wholesale/contract, `city_id`, `effective_from`, USD, author, reason; history kept. With Day 07, effective-time indexes and serialized writes enforce the city-specific timeline. Missing city prices display as Not Set. Precedence
contract > approved wholesale > retail; no overlapping active intervals per scope. Server re-quotes; integer cents per
selling unit; KG line = cents × grams / 1000, round once (half-up proposed). Snapshot price, unit, name, qty, fees on
orders; never mutate history.
Pages: Categories, Units, Products, Prices (list/history/change). Image upload with MIME/size validation, S3 object
key (not arbitrary URL). Permissions: `can_create_product`, `can_edit_product`, `can_change_product_price`,
`can_manage_category`, `can_manage_unit`, `can_upload_product_image`.
**Acceptance:** 3 mangoes = $1.50; 1.5 kg potatoes = $1.50; reject fractional pieces/invalid increments; inactive hidden.

## 06. Cities, procurement and warehouse

Each city starts with an empty embedded storage types list. Administrators enter a name and active status for each type when saving the city. Names are unique within a city. Storage zones reference the selected type’s ObjectId. Storage zone forms load active types for the selected warehouse’s city. Existing zones retain a disabled type, and a referenced type cannot be removed.

New warehouses get `WRH-N` and new storage zones get `STR-N` from independent global MongoDB counters. The server allocates each number atomically at creation. Editing and deactivating records preserve their code. Legacy renumbering preserves record IDs and relationships and requires explicit approval.

Cities have case-insensitive unique `name_en` and `name_so` fields, a unique city code, a time zone, a currency (USD for the MVP), an active status and dynamic procurement settings. Each setting defines a charge with a city-unique code, operation, method, default, override permission, required flag, active status and sort order. Operations store `0` for Add and `1` for Deduct. Methods store `0` for Manual, `1` for Fixed and `2` for Percentage. Admin forms display these labels.

Manual charges take a purchase-specific amount, which is explicitly entered when required. Fixed and percentage defaults can be overridden when the city allows it and the administrator has the override grant. The server validates the city revision and charge IDs. Percentage charges use the item subtotal and stored integer basis points. The server rounds to whole cents once, half up. Purchase lines store purchase quantity in the configured base units and snapshot the selling and purchase units. Identical units and compatible weight units convert automatically to the product’s base units. Other combinations can store an optional expected quantity per purchase unit and a calculated inventory estimate. Item cost uses the ordered quantity and unit purchase cost. Actual quantities are recorded at receiving.

Suppliers have contact details, a physical location and one or more operating cities. A purchase requires an eligible active supplier and an active warehouse in the selected city. A purchase stores its line and charge snapshots, subtotal, additions, deductions and total. City settings apply to future purchases. Drafts require review after settings changes. Confirmed orders retain their original amounts. Purchase costs remain independent of retail and wholesale prices.

Purchase statuses store `0` Draft, `1` Ordered, `2` Partially Received, `3` Received and `4` Cancelled. Confirmation creates no stock. Authorized receiving records actual inventory and checks cumulative purchase quantities against each line's ordered units. Actual quantity equals accepted, held and rejected quantities combined. Variances and quality discrepancies require notes. Once all purchase units are received and receipt discrepancies are documented, the purchase becomes Received. Supplier credit or replacement remains a separate commercial matter. A confirmed receipt prevents purchase cancellation.

Each receipt has an `SR-N` ID and immutable line snapshots. Accepted and held quantities create separate `BCH-N` batches with one RECEIVE movement per batch. Rejected quantities and their costs remain on the receipt. Receipts, batches, movements, purchase updates and activity logs commit atomically on MongoDB. A purchase revision and unique per-purchase idempotency key protect against oversubmission and duplicate stock.

New assignments use active zones and enabled storage types in the purchase warehouse's city. A disabled storage type preserves prior stock. Availability counts accepted, active, unexpired stock in operational locations, less reserved quantities. Batches with no expiry date can be available and are flagged separately. Held stock uses its own quality status. Stock Overview groups actual batches by product, city and warehouse, and checks low-stock thresholds against available quantities.

Acquisition costs use the confirmed purchase total. Net charges are spread by line subtotal, with an equal line allocation if the subtotal is zero. Each partial receipt takes the difference between cumulative rounded shares so the last receipt reconciles every cent. The receipt splits that cost by actual accepted, held and rejected base quantities. When a package contains no usable or rejected units to count, its cost is recorded as unresolved on the receipt. Current procurement settings and selling prices do not enter this calculation.

Day 08 pages include Receive Stock, Stock Receipts, Inventory Batches and Stock Overview. The MongoDB Receive Stock grant covers confirmation independently of purchase and inventory viewing grants. Later modules add hold release, adjustments, transfers, wastage, reservations, dispatch and FEFO selection.

## 07. Customers, delivery zones and contracts

Customers: E.164 phone unique, name, locale, type INDIVIDUAL/BUSINESS, active, optional business profile.
Addresses: label, district, zone_id, text, confirmed lat/lon, contact, default; ownership enforced. Zone: name,
`fee_cents`, active, optional windows/capacity, service area. Server validates serviceability.
Contract: business customer, start/end, status, products, price rules, payment terms, approved credit limit, billing
cycle, delivery instructions; optional schedule link. Contract price overrides retail during validity. Credit needs
explicit approval and exposure check. Invoices per delivery or grouped (billing cycle TBD); no double invoicing.

## 08. Order workflow

Sources ADMIN / CUSTOMER / SCHEDULE. Lines snapshot product, unit, base qty, price, line total, allocated batches.
Header: unique `order_number`, customer, address snapshot, zone fee snapshot, subtotal, total, currency, window,
source, optional occurrence/contract, payment + fulfillment status.
Flow: quote → confirm → validate → reserve (transaction) → CONFIRMED → FEFO pick → pack → assign → dispatch → delivered.
Statuses PENDING, CONFIRMED, PREPARING, READY, ASSIGNED, OUT_FOR_DELIVERY, DELIVERED, CANCELLED, FAILED;
valid transitions only, history recorded. Pre-dispatch cancel releases stock (+ refund); after dispatch use
failed/return flow. Weight deviations need approved revised quote/refund. No automatic substitutes.
Admin lists: All, Today, Pending, Preparing, Dispatch, Completed, Exceptions.

## 09. Recurring schedules and pricing

> **Pricing model support (2026-12-09):** a recurring delivery will be quoted with `get_current_prices(product_ids, delivery_time)`
> at generation time (current price, never the original booking price), sent as an advance notice, and the confirmed
> order stores a price snapshot so later price changes never alter it. Contract prices will be a third `price_type`
> (CONTRACT) scoped by contract; resolution order contract → approved wholesale (eligible business customers only, never
> by quantity) → retail.

Schedule is a template, not an order: `schedule_number`, customer, address, items {product_id, qty_base},
recurrence DAILY/WEEKLY/MONTHLY, weekdays or month_day (1–28), window, timezone Africa/Mogadishu, start/end,
`next_occurrence_at` (UTC), status ACTIVE/PAUSED/CANCELLED/COMPLETED, optional contract, version, notice policy.
Edits affect future unconfirmed occurrences only. `schedule_occurrences` unique (schedule_id, occurrence_key);
states PLANNED, NOTIFIED, CONFIRMED, SKIPPED, FAILED, GENERATED. Worker sends price quote before delivery, waits for
explicit confirmation (or approved consent policy), generates order exactly once. No unattended price increases or
charges. Proposed notice 24 h, cutoff 12 h (owner to approve); no response → skip/hold. Don't reserve future stock.
BullMQ deterministic job IDs, retries/backoff, reconciliation; Redis not source of truth; restarts never duplicate.

## 10. Drivers, dispatch and payments

Drivers: unique phone, name, active, vehicle, availability; admin-provisioned; phone OTP (provider audience).
Delivery: order_id, driver_id, status ASSIGNED/ACCEPTED/PICKED_UP/DELIVERED/FAILED, timestamps, proof, failure reason.
Driver sees only own assignments. Admin assigns/reassigns (audited); no auto-routing. Proof via customer
confirmation code (hashed, rate-limited). COD recorded by driver, reconciled by admin.
Payments: order/invoice, method MOBILE_MONEY/COD/CREDIT, `amount_cents`, currency, status
PENDING/PAID/FAILED/REFUND_PENDING/REFUNDED, unique external reference, idempotency key, redacted provider response.
Mobile money adapter: initiate/status/webhook; verify signature, merchant, amount, currency, order; replay protection;
never trust client success. Refunds explicit and audited.
Pages: Drivers, Dispatch Board, Deliveries, Payments, COD Reconciliation, Invoices, Receivables, Expenses; reports
revenue net refunds, COGS (batch basis), waste, delivery expenses, receivables.

## 11. Mobile API contract

Prefixes `/api/v1/customer`, `/api/v1/provider`. JSON, ISO-8601 UTC, string IDs, integer base quantities, cents,
locale en/so.
- Success `{success:true, data, meta}`; error `{success:false, error:{code,message,fields}, request_id}`.
- 400 validation, 401 token, 403 audience/role, 404 inaccessible, 409 conflict, 429 throttled, 503 unavailable.
- Pagination capped at 100; whitelisted filters/sort. Never accept customer_id/driver_id as authorization.
- Access token ~15 min; rotating hashed refresh tokens; separate audiences. OTP: random, hashed, 5 min expiry, 5
  attempts, resend cooldown, phone/IP quotas, generic responses, sandbox only in non-prod; never in responses/logs.
- `Idempotency-Key` on order creation, payment initiation, occurrence confirmation, driver state changes.

**Customer:** `POST /auth/otp/request`, `POST /auth/otp/verify`, `POST /auth/refresh`, `POST /auth/logout`,
`GET|PATCH /profile`, `GET /categories`, `GET /products`, `GET /products/:id`, `GET /zones`,
`GET|POST /addresses`, `PATCH|DELETE /addresses/:id`, `POST /cart/quote`, `POST|GET /orders`, `GET /orders/:id`,
`POST /orders/:id/cancel`, `POST|GET /orders/:id/payment`, `GET|POST /schedules`, `GET|PATCH /schedules/:id`,
`POST /schedules/:id/{pause,resume,cancel}`, `POST /schedules/:id/occurrences/:key/{skip,confirm}`,
`GET /notifications`, `POST /notifications/:id/read`, `PUT /devices/:id`.

**Provider:** `POST /auth/otp/{request,verify}`, `POST /auth/{refresh,logout}`, `GET /profile`,
`PATCH /availability`, `GET /deliveries`, `GET /deliveries/:id`,
`POST /deliveries/:id/{accept,reject,pickup,complete,fail}`, `GET /notifications`,
`POST /notifications/:id/read`, `PUT /devices/:id`.

Webhook `POST /api/v1/webhooks/mobile-money/:provider` (signature + replay protection). Health `/health/live`,
`/health/ready` on each server, no secret output.

**Admin routes:** `/login`, `/logout`, `/dashboard`, `/administration/{admins,roles,menus,permissions,audit}`,
`/products`, `/categories`, `/units`, `/prices`, `/suppliers`, `/purchase-orders`, `/stock-receipts`, `/inventory`,
`/batches`, `/wastage`, `/warehouses`, `/customers`, `/zones`, `/orders`, `/schedules`, `/contracts`, `/drivers`,
`/dispatch`, `/payments`, `/invoices`, `/expenses`, `/reports`. Each: GET list, GET `/new`, POST create, GET `/:id`,
GET `/:id/edit`, PATCH update; state changes `POST /:id/action`.

Quote example: 3 mangoes (50¢) + 1500 g potato (100¢/kg) = subtotal 300, fee 100, total 400 cents.
Quotes stored server-side, tied to principal, expire, revalidated at submission.

## 12. Database inventory and indexes

Every business document: `created_at`, `updated_at`, actor IDs; schema validation; soft-deactivate master data;
immutable stock/payment history; index FKs per real queries; event collections instead of unbounded arrays.

| Collection | Key constraints |
|---|---|
| admins | `email_normalized` unique |
| roles | `name` unique |
| menus | `key` unique |
| permissions | `key` unique |
| audit_logs | index target + date |
| categories / units | `code` unique |
| products | `sku` unique |
| product_prices | overlap guard per scope |
| warehouses / storage_zones | `code` unique |
| purchase_orders, stock_receipts | `unique_id` unique; receipts also unique by purchase and idempotency key |
| inventory_batches | `unique_id` unique; unique receipt item and quality; location, product and expiry lookup |
| stock_movements | `unique_id` unique; unique batch, movement type and reference |
| contracts, order_schedules, orders, invoices | `number` unique |
| customers | `phone_normalized` unique |
| customer_addresses | ownership index |
| delivery_zones | `code` unique |
| cart_quotes | TTL on expiry (transient only) |
| schedule_occurrences | unique schedule_id + occurrence_key |
| orders | partial unique on schedule occurrence |
| order_events | order_id |
| drivers | normalized phone unique |
| deliveries | one active delivery per order |
| payments | `provider_ref` unique partial |
| payment_events | unique provider + event_id |
| notifications | unique event key per recipient |
| devices | unique principal + device |
| auth_challenges | TTL; enforce expiry in code |
| refresh_sessions | token hash unique |
| idempotency_records | unique principal + action + key |
| outbox_events | unique event key |

Transactions for multi-document stock/credit/order/payment; no network calls inside transactions; outbox written in
the transaction, delivered by worker. Never auto-expire financial or audit history.

## 13. Figma handoff

Founder creates the Figma file. Pages: Foundations, Components, Customer flows, Provider flows, Prototype, Handoff.
Frame 390×844. Customer nav Home/Shop/Schedules/Orders/Account; Provider nav Today/History/Account.
Screens C01–C18 (splash, phone, OTP, home, shop, product, cart, address, checkout, schedule builder, confirmation,
orders, order detail, schedules, schedule detail, price notice, notifications, account) and P01–P08 (driver login,
today, assignment, pickup, delivery, history, profile, notices). Mobile app never computes authoritative price or stock.

## 14. Testing, operations and deployment

Unit tests: quantity, money, recurrence, state machine, permission resolver. Integration: replica-set Mongo + Redis,
supertest. Critical cases listed in PDF §14 (menu direct URL, deny override, stale session, last admin, CSRF, OTP
replay, cross-tenant access, overselling, duplicate jobs, price consent, FEFO hold, duplicate webhook, partial
payment, cancel release, credit race, COD reconciliation, invalid transitions, upload checks, backup restore).
Seed synthetic data only (mango/potato, farmer, warehouse, zone, admin type 0 + type 1, two customers, two drivers).
Deploy: Ubuntu, firewall, non-root user, Node LTS, PM2 (origin-admin, origin-api, origin-worker), Nginx HTTPS
proxies, Atlas allowlist + least-privilege user, graceful shutdown, structured logs with redaction, monitoring,
Atlas snapshots with tested restore.

## 15. Acceptance gates

- **Gate A** admin foundation: login/logout/idle expiry, type 0/1, dynamic menus, overrides, direct-route checks, audit.
- **Gate B** operations: piece/weight products, batch receiving, FEFO reserve, cancel/release, waste, cost reports.
- **Gate C** orders: one-time + recurring, price notice, contract/credit, dispatch, COD/mobile-money sandbox.
- **Gate D** API/Figma: tested OpenAPI + Postman, mobile auth, critical flows, Figma mapping, handoff.
- **Gate E** MVP: end-to-end journeys, reconciliation, error states, staging deploy, defect triage.

**Open owner decisions:** SMS/OTP and mobile-money providers, merchant credentials/webhook format, domains, driver
verification, zone boundaries/charges, delivery windows/capacity, notice/cutoff times, consent and substitutions,
refund policy, credit terms, wholesale thresholds, unit increments/rounding, shelf-life/storage rules, legal/food
safety, audit retention, app store accounts, colleague availability.

## 16. Feasibility

37 days, Friday rest, 64–96 founder hours — aggressive. Prioritize admin, inventory, orders, minimal recurring and
dispatch. If behind: deliver tested admin/API + Figma + partial mobile; never drop security, stock or payment safeguards.
