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

Creates the sidebar menus (Dashboard; Products → Categories, Units, Product List, Product Prices; Inventory → Warehouses, Storage
Zones; Administration → Admin List, Menu List, Activity Logs) and the hidden add/edit/detail/update-price/price-history pages, plus the
`admins`/`menus`/`activity_logs` indexes. Safe to run again: it only inserts menus that are missing.
After that, manage menus and administrators from the admin panel (Administration).

## Initial master data

```powershell
npm run seed:master_data
```

Creates categories Fruits and Vegetables and units PCS and KG, plus the catalog and `product_prices` indexes (the price indexes are part of the overlap guard, so run
this before setting prices). Safe to run again. Other
units (BUNCH, BOX, BAG, PACK, G) are added from Products → Units.

## Run

Each process starts independently:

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
