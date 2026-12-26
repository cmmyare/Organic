# ORIGIN

*Quality begins at the source.*

ORIGIN sources fruits and vegetables from farmers, stores them, and delivers to households, hotels and restaurants in
Mogadishu. This repository holds the admin panel and the customer/driver API. A background worker is added with
recurring orders (Day 11).

## Requirements

- Node.js 22 or newer
- A MongoDB Atlas database (dev: `organic`)
- Redis (admin sessions; the admin server will not start without `SESSION_REDIS_URL`)

## Setup

```powershell
npm install
copy .env.example .env   # then fill in MONGO_URI and SESSION_SECRET
```

Generate a session secret:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## First admin (one time)

```powershell
$env:ADMIN_SEED_PASSWORD = '<strong password, 12+ characters>'
npm run seed:admin -- --email you@example.com --name "Your Name"
Remove-Item Env:ADMIN_SEED_PASSWORD
```

This creates the first general admin (type 0) and the `admins`/`menus` indexes. It refuses to run again once a
type 0 admin exists.

## Initial menus

```powershell
npm run seed:menus
```

Creates the sidebar menus (Dashboard; Settings → Cities; Procurement → Suppliers, Purchase Orders and Stock Receipts; Products → Categories, Units, Product List, Product Prices; Inventory → Warehouses, Storage Zones, Stock Overview and Inventory Batches; Administration → Admin List, Menu List, Activity Logs) and the hidden action and detail pages, plus the
`admins`/`menus`/`activity_logs` indexes. Safe to run again: it only inserts menus that are missing.
After that, manage menus and administrators from the admin panel (Administration).

## Initial master data

```powershell
npm run seed:master_data
```

Creates Mogadishu (MGQ, USD, Africa/Mogadishu), the categories Fruits and Vegetables and units PCS and KG, plus the city, supplier, purchase order, catalog and `product_prices` indexes (the price indexes are part of the overlap guard, so run
this before setting prices). Safe to run again. Other
units (BUNCH, BOX, BAG, PACK, G) are added from Products → Units.

## Bilingual name migration

Cities and categories store English and Somali names in `name_en` and `name_so`. On an existing database, run the read-only report and then apply the migration before starting the updated admin server or running Day 7 backfill. Pause writes to cities and categories while the migration runs.

```powershell
npm run migrate:names
npm run migrate:names -- --apply
```

The migration builds case-insensitive unique indexes on the name fields, removes the old duplicate fields and indexes, and preserves display names and record IDs. Fresh databases get the new indexes from `npm run seed:master_data`. Menu registration runs independently.

## Day 7 database rollout

For an existing database, run the read-only report first. It lists eligible warehouse records, unassigned price history, and superseded index names.

```powershell
npm run city:backfill
```

After reviewing the report, pause writers to the existing pricing and warehouse modules. Run `npm run city:backfill -- --apply` to initialize the new indexes, assign clearly labeled Mogadishu warehouses, and retire the two old global price indexes. Add `--assign-legacy-prices-to-mogadishu` only after verifying each reported legacy price belongs to Mogadishu. The script preserves price intervals and rejects overlapping timelines before assignment. Unassigned prices remain available from Price History. Assign ambiguous warehouses from Edit Warehouse. Run `npm run seed:menus` to register the new permissions.

### Day 7 admin pages

| Module | Page URLs |
|---|---|
| Cities | GET `/city_list`, `/add_city`; POST `/edit_city`, `/city_details` |
| Suppliers | GET `/supplier_list`, `/add_supplier`; POST `/edit_supplier`, `/supplier_details`, `/supplier_purchase_history` |
| Purchase orders | `/purchase_order_list`, `/add_purchase_order`, POST `/edit_purchase_order`, POST `/purchase_order_details`, POST `/confirm_purchase_order` |
| City pricing | `/product_price_list?city_id=<ID>`, `/update_product_price`, `/product_price_history?city_id=<ID>` |

### Manual acceptance checks

1. Create a second city and set a different retail price for the same product in each city. Verify Product Prices and Price History, including a missing wholesale price and a scheduled price.
2. Assign warehouses to their cities. Register a supplier with a physical location and operating cities. Verify that changing the purchase city refreshes suppliers, warehouses, and charge definitions.
3. Set up manual, fixed, and percentage charges in City Management. To reproduce the brief, use a $140 item subtotal, $10 manual transportation, $2 fixed loading, and a 2% deduction. Check the $149.20 total and confirm that the item selling and purchase units can differ.
4. Save a draft and change the city defaults. Verify that confirmation requires review, that saved draft inputs remain visible, and that orders confirmed earlier retain their saved totals. Cancel an eligible order and verify its reason and activity history.
5. Sign in as a Sub Admin with view grants only. Check that direct edit URLs, purchase settings AJAX, and confirmation or cancellation requests are denied. Verify that a buyer needs the separate Override Purchase Charges grant to override a fixed or percentage charge.

## Purchase order IDs

New purchase orders use the `PU-1`, `PU-2`, `PU-3` sequence. Use the report to review proposed IDs for existing purchases.

```powershell
npm run purchase:migrate_ids
```

To apply the reviewed IDs, pause purchase writes and run `npm run purchase:migrate_ids -- --apply`. The migration creates the purchase indexes and updates each legacy `unique_id` and the purchase counter in one transaction. It preserves existing order numbers, MongoDB ObjectIds, and relationships.

## City storage and automatic codes

```powershell
npm run storage:migrate
```

The report previews ObjectIds for existing city storage types and matches legacy zone strings to types already saved for the warehouse’s city. After approval, pause city, warehouse and storage zone writes and run `npm run storage:migrate -- --apply`. Unmatched zones keep their historical type. Link the warehouse to its city, if needed, and add a type with the historical name before rerunning. To review legacy warehouse or zone renumbering separately, use `npm run storage:migrate -- --codes`. A fresh city starts with an empty list. Move existing zones before changing a warehouse to another city, since zone types belong to their original city.

1. Open **Settings → Cities → Edit**. Add several storage types, set each Active switch, and save the city once. Reopen it to verify the saved rows.
2. Open **Inventory → Storage Zones → Add**. Select a warehouse, then switch to a warehouse in another city. Verify the choices refresh and the earlier selection clears.
3. Disable a type already used by a zone. Verify the zone still displays its type and that the Add form omits it. Remove an unused type from the city and save. The server will ask you to disable any referenced type you try to remove.
4. Create and edit a warehouse and storage zone. Verify the generated `WRH-N` and `STR-N` codes stay fixed after editing.

## Day 8 stock receiving

Use a MongoDB replica set or Atlas cluster. Run `npm run seed:master_data` to create the receipt, batch and movement indexes and `npm run seed:menus` to register their menus. Both seeds are idempotent. Grant Sub Admins **Receive Stock** separately from purchase viewing. Stock Receipt Details and Inventory Batch Details also have their own grants.

| Method | Page or action |
|---|---|
| POST | `/receive_stock`, `/confirm_stock_receiving`, `/stock_receipt_details`, `/inventory_batch_details` |
| GET | `/stock_receipt_list`, `/inventory_batch_list`, `/stock_overview` |

1. Configure active storage types in the purchase city and add eligible zones in the destination warehouse. Add BOX from Products → Units if needed. Confirm a test purchase for 5 boxes of Mango, expected 10 PCS per box, totaling $30 after charges.
2. Select **Receive Stock** from the purchase. Receive 3 boxes with 30 actual PCS, 28 accepted, 1 on hold and 1 rejected. Assign zones for the accepted and held stock, add quality notes and confirm. Check that the purchase has 2 boxes outstanding, 28 PCS available and 1 PCS held.
3. Receive the remaining 2 boxes with all 20 PCS accepted. Use future expiry dates for both receipts to verify that the purchase is Received, 49 PCS are on hand, and 48 PCS are available. The rejected piece appears on the receipt. Verify that the two receipts allocate a combined $30 and the receipt details show the batch IDs.
4. Confirm and receive a separate test purchase for 25.235 KG of Potato. Verify that Inventory Batches displays 25.235 KG and stores 25,235 base grams. Leave expiry blank on one batch to check the no-expiry warning, and use a past receipt with an elapsed expiry to verify that expired stock is excluded from availability.

## Day 08.1 regional administration

The hierarchy is Country → Operational Region → City → Warehouse → Storage Zone → Inventory Batch. Countries and regions are configured under Settings. Each new country gets a `CTR-N` identifier, and each region gets a `REG-N` identifier. These sequences are independent of the codes entered on the form.

A Global General Admin is type 0 with `can_view_all_regions: true` and no country or region assignment. A Regional Admin is type 0 with an active country and region assignment. Regional Admins can run operations and manage Sub Admins in their region. Sub Admins are type 1 and need both an active assignment and the corresponding menu grant. A Regional Admin can view the shared catalog. Global General Admins manage its structure and global menu definitions. Prices remain city-specific.

| Method | Settings pages and actions |
|---|---|
| GET | `/country_list`, `/region_list`, `/add_country`, `/add_region` |
| POST | `/country_details`, `/region_details`, `/edit_country`, `/edit_region` |
| POST | `/save_country_details`, `/update_country_details`, `/update_country_status`, and corresponding region actions |

### Existing databases

1. Run `npm run regions:migrate` against the intended database. It reports record counts, existing administrators and locations, unresolved relationships, and any proposed updates. This command is read-only.
2. Approve one existing active type-0 administrator by MongoDB ID for the global bootstrap. Pause old writers before applying an approved manifest. First apply a manifest containing just `bootstrap_admin_id`. Run `npm run seed:menus` and `npm run seed:master_data -- --indexes-only`, then start the updated admin. An older account without a valid assignment or approved global access is denied by the new middleware.
3. Sign in as the approved Global General Admin and add the required countries and regions. Extend the manifest with the approved city and administrator mappings, using MongoDB ObjectIds. For each city, choose its operational region independently.
4. Run `npm run regions:migrate -- <manifest.json>` and review the resulting plan. After approval, pause writers again, then run `npm run regions:migrate -- <manifest.json> --apply`. The migration uses a transaction and changes geographical fields only on operational records. It preserves document IDs, source references, quantities, and monetary values. Unresolved records stay unavailable to scoped accounts. Legacy price history without a city needs a separately verified city assignment. Historical system-wide audit records stay global.

```json
{
  "bootstrap_admin_id": "<approved existing admin ObjectId>",
  "city_regions": { "<city ObjectId>": "<region ObjectId>" },
  "admin_regions": { "<admin ObjectId>": "<region ObjectId>" }
}
```

### Manual verification

Create one country with two operational regions and a second country with another region in a test database. Assign cities and warehouses in each. Sign in as a Regional Admin and verify the city, purchase, receipt, and inventory views and totals cover only that region. Create a Sub Admin there and verify that the same records also require the relevant menu grant. Use a known foreign purchase ID on a protected POST and verify access is denied. Confirm a purchase and receipt in the assigned region, then check that another region sees neither record.

## Day 09 regional inventory operations

Run the following from the repository root with the intended MongoDB replica set configured in `MONGO_URI`. For an existing database, pause inventory writes during the index rollout. The first command builds and verifies the segment-aware receipt item uniqueness index before dropping the old index. It preserves the original receipt items and batch references.

```powershell
npm run seed:master_data -- --indexes-only
npm run seed:menus
```

Grant each Sub Admin the needed list, form and detail menus. The form grant covers the corresponding confirmation action. Existing authentication, CSRF and region checks apply to all requests. Lists support GET and POST filters. Record forms and details use hidden-ID POST navigation.

| Inventory menu | List | Form and confirmation | Details |
|---|---|---|---|
| Stock Adjustments | `/stock_adjustment_list` | `/adjust_stock`, `/confirm_stock_adjustment` | `/stock_adjustment_details` |
| Wastage | `/wastage_list` | `/register_wastage`, `/confirm_wastage` | `/wastage_details` |
| Quality Hold | `/quality_hold_list`, `/quality_inspection_list` | `/inspect_quality_hold`, `/confirm_quality_inspection` | `/quality_inspection_details` |
| Storage Transfers | `/storage_transfer_list` | `/transfer_stock`, `/confirm_storage_transfer` | `/storage_transfer_details` |
| Expiry Monitoring | `/expiry_monitoring` | Actions are available from the batch rows | `/inventory_batch_details` |
| Stock Movements | `/stock_movement_list` | | `/stock_movement_details` |

### Manual verification in a test database

1. Open **Settings → Cities → Edit City → Inventory Settings**. Add adjustment and wastage reasons, configure the notes and expiry settings, and save once. Reopen the form, then disable a reason after using it and verify the saved operation still shows its original name. Adjustments and wastage require an active reason for that city.
2. Receive 50 PCS of Mango for $30. Register wastage of 5 PCS from **Inventory Batches → Action**. Confirm 45 PCS remain with a value of $27 and the wastage cost is $3.
3. Adjust the recorded quantity to a physical count of 43 PCS. Confirm a 2 PCS deduction and $25.80 remaining. Try a second adjustment from the old form and verify it is rejected. For an increase, enter the total acquisition value added and its basis. Enter weight quantities in whole grams.
4. Transfer 20 PCS to another active zone with an enabled storage type in the same warehouse. Confirm the linked batches contain 23 PCS and 20 PCS, with a combined value of $25.80. Review both movement entries. A full transfer keeps the existing batch ID.
5. Receive 10 PCS on quality hold. Inspect and approve 8 PCS, reject 2 PCS, and choose a destination for the approved stock. Confirm 8 PCS move to accepted stock and 2 PCS remain held. Register wastage to remove the rejected units. Confirm the inspection and disposal are separate records.
6. Use a batch with a past expiry and another within the city's warning period. Check **Expiry Monitoring** and **Stock Overview**. A batch expires at the start of the day after its expiry date in the city's time zone. A warning of zero disables advance notices. Undated stock is available only when the product explicitly allows it. FEFO orders eligible dated stock by expiry, then receipt date, then batch ID, with eligible undated stock last.
7. As a Central Regional Admin and a Central Sub Admin, verify Southern records and totals stay out of view. Submit a known Southern batch ID through a protected form and verify access is denied. Give the Sub Admin the Wastage list grant alone and verify it cannot register wastage.

## Day 10 customers and addresses

Run from the repository root. Check that `MONGO_URI` points to the intended development database first. Every command is safe to repeat.

```powershell
npm run seed:menus
npm run seed:master_data -- --indexes-only
```

Day 11.1 replaced the map zones with districts and delivery routes. The zone pages are hidden from the sidebar, and their records, URLs and grants stay.

`MAP_TILE_URL` and `MAP_ATTRIBUTION` are optional. The default is OpenStreetMap, which suits development and light use. Choose a tile provider with a service agreement before production traffic.

| Menu | Visible page | Hidden pages (grant separately) | Actions covered by the grant |
|---|---|---|---|
| Customers | GET, POST `/customer_list` | GET `/add_customer` | `/save_customer_details` |
| | | POST `/edit_customer` | `/update_customer_details`, `/update_customer_status` |
| | | POST `/customer_details`, `/customer_address_list` | |
| | | POST `/add_customer_address` | `/save_customer_address` |
| | | POST `/edit_customer_address` | `/update_customer_address`, `/set_default_customer_address`, `/update_customer_address_status` |
| Delivery | GET `/delivery_zone_list` | GET `/add_delivery_zone` | `/save_delivery_zone` |
| | | POST `/edit_delivery_zone` | `/update_delivery_zone`, `/update_delivery_zone_status` |
| | | POST `/delivery_zone_details` | |

The map lookups `/get_city_delivery_zones` and `/get_delivery_zone_by_location` are available to admins who can open a page with a map. Type 0 admins need no assignment. For a Type 1 admin, open Settings → Admins → Edit and select the menus.

Set up a city in this order: add customer types in Edit City, add districts and delivery routes, then register customers and addresses.

### Demo data

Start the admin server, then run the seed in a second terminal. It refuses to run unless `NODE_ENV` is `development` and `--database` matches `MONGO_URI`. It needs active Mogadishu and Gaalkacyo cities in two regions.

```powershell
npm run seed:demo -- --database organic
npm run seed:demo -- --database organic --verify
```

The demo accounts are `demo.global@origin.test`, `demo.south@origin.test`, `demo.central@origin.test`, `demo.south.readonly@origin.test` and `demo.south.editor@origin.test`. Their generated password is in `.env.demo`, which Git ignores. All phones, areas and addresses are fictional, and no message is sent.

### Manual verification

1. Edit City → Mogadishu: an inactive customer type must not appear in Add Customer.
2. Add Customer: choosing a business type shows Business Details and requires a business name.
3. Add two addresses. Only the first is the default. Set the other as default and check that the first is unset.
4. Sign in as `demo.south` and check that Gaalkacyo records are missing. Sign in as `demo.south.readonly` and check that add, edit and status actions are missing.

## Day 11 customer orders and stock reservations

Run from the repository root, with `MONGO_URI` set to the intended development database. Every command is safe to repeat.

```powershell
npm run seed:menus
npm run seed:master_data -- --indexes-only
```

| Page or grant (Orders menu) | Method | Actions covered by the grant |
|---|---|---|
| `/customer_order_list` (visible) | GET, POST | List and filters only |
| `/customer_order_details` (hidden) | POST | Read only |
| `/add_customer_order` (hidden) | GET | `/save_customer_order_draft` and the form lookups |
| `/edit_customer_order` (hidden) | POST | `/update_customer_order_draft` and the form lookups |
| `/confirm_customer_order` (hidden) | POST | Final quote page and confirmation |
| `/cancel_customer_order` (hidden) | POST | Cancellation |

The form lookups are `/get_order_customers`, `/get_order_customer_options`, `/get_order_products` and `/get_customer_order_quote`. Batch details on an order also need `/inventory_batch_list` or `/inventory_batch_details`. Type 0 admins need no assignment. For a Type 1 admin, open Settings → Admins → Edit and select the menus. Seeing the list never allows creating, confirming or cancelling.

An order needs an active customer, an address in a district that an active delivery route reaches, an active warehouse with a district in that city, a current retail price and accepted, unexpired stock.

### Demo data

Start the admin server, then run these in a second terminal.

```powershell
npm run seed:demo -- --database organic --stage districts
npm run seed:demo -- --database organic --stage customers
npm run seed:demo -- --database organic --stage orders
npm run seed:demo -- --database organic --verify
```

The orders stage receives stock through real purchases and receipts, then creates nine orders through the real workflow: four drafts, three confirmed and two cancelled. `--verify` compares the reserved stock of every batch with confirmed orders and the movement ledger.

### Manual verification

1. Add Customer Order: choose Amina Demo, 4 mango and 3.5 KG potato. The Home address is in Hawlwadaag, and the warehouse is chosen automatically while it is the only one in Mogadishu with a district. The total is $5.50 + $1.00 = $6.50. Save Draft reserves nothing.
2. Confirm Order shows the final quote. Accept it, then open the batch: Reserved increases and On hand does not change.
3. Before accepting another quote, change the product's price in a second tab. The page asks for the updated total.
4. Cancel the order with a reason. The same batches are released, and Stock Movements shows Reserve and Release Reservation.
5. Sign in as `demo.south.readonly` and check that only View Details is offered.

## Day 11.1 districts and delivery routes

Orders are priced from the warehouse district to the customer's district. Run from the repository root, with `MONGO_URI` set to the intended development database. Every command is safe to repeat.

```powershell
npm run seed:menus
npm run seed:master_data -- --indexes-only
npm run districts:report
```

`seed:menus` adds the six menus below. When it first adds Delivery Routes, it also hides Delivery Zones from the sidebar. `districts:report` changes nothing. It lists the warehouses, addresses and drafts that need a district. An admin chooses each one, because the saved text does not prove the location.

| Menu | Visible page | Hidden pages (grant separately) | Actions covered by the grant |
|---|---|---|---|
| Settings → Districts | GET `/district_list` | GET `/add_district` | `/save_district_details` |
| | | POST `/edit_district` | `/update_district_details`, `/update_district_status` |
| Delivery → Delivery Routes | GET `/delivery_route_list` | GET `/add_delivery_route` | `/save_delivery_route` |
| | | POST `/edit_delivery_route` | `/update_delivery_route`, `/update_delivery_route_status` |

Type 0 admins need no assignment. For a Type 1 admin, open Settings → Admins → Edit and select the menus.

### Demo data

Start the admin server, then run these in a second terminal, in this order.

```powershell
npm run seed:demo -- --database organic --stage setup
npm run seed:demo -- --database organic --stage districts
npm run seed:demo -- --database organic --stage customers
npm run seed:demo -- --database organic --stage orders
npm run seed:demo -- --database organic --verify
```

The demo gives a district only to records whose names start with ORIGIN DEMO or that the demo created.

| Route from Hodan to | Hodan | Hawlwadaag | Warta Nabada | Wadajir | Dayniile | Hamar Weyne | Boondheere, Abdiaziz |
|---|---|---|---|---|---|---|---|
| Fee | $0.50 | $1.00 | $1.50 | $1.50 | $2.00 | Inactive | No route |

### Manual verification

1. Settings → Districts: adding Hodan to Mogadishu again is refused. Hodan cannot be deactivated while a route or warehouse uses it.
2. Inventory → Warehouses → Edit: the District list changes with the city, and saving without a district is refused.
3. Delivery → Delivery Routes: adding Hodan → Hawlwadaag again is refused.
4. Add an address to a customer without coordinates. The list shows its district and delivery fee.
5. Add Customer Order for Amina Demo, Home: 1.5 KG tomato, 4 KG potato and 5 mango. The total is $8.30 + $1.00 = $9.30.
6. Confirm it, then change the Hodan → Hawlwadaag fee. The confirmed order keeps $9.30, and a new order uses the new fee. Set the fee back to $1.00.
7. Choose Caasho Demo. Boondheere has no route, so the page shows Delivery unavailable and the order cannot be confirmed.

## Run

Nodemon restarts the admin when admin or shared files change. It restarts the API when app or shared files change. Start the two development processes with the commands below.

```powershell
npm run dev:admin    # http://127.0.0.1:3001  (sign in at /login)
npm run dev:api      # http://127.0.0.1:3002
```

Health checks on both servers: `/health/live` (process up) and `/health/ready` (database/Redis reachable, 503 if not).

## Test

```powershell
npm test
npm run lint
```

## Docs

- [docs/01-master-spec.md](docs/01-master-spec.md) — business and software specification
- [docs/02-daily-plan.md](docs/02-daily-plan.md) — day-by-day plan to 31 Dec 2026
- [docs/03-progress.md](docs/03-progress.md) — progress reports
- [docs/04-decision-log.md](docs/04-decision-log.md) — decisions
