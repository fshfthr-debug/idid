# Database setup and migrations

SiteTrackerPro uses PostgreSQL. This folder holds the baseline schema, versioned migrations and the guide for repeatable setup.

## Files

| Path | Purpose |
|---|---|
| `database/schema.sql` | Baseline schema: all tables, indexes, views, functions and seed material rows. Applied once as migration `0001`. |
| `database/migrations/0002_cad_drawings_hardening.sql` | CAD drawing checks, JSONB validation trigger and list index. |
| `backend/scripts/db-setup.js` | Runner for `migrate`, `status` and `seed`. |

The runner keeps a `schema_migrations` table. It takes a PostgreSQL advisory lock, so two deployments cannot apply the same migration at the same time. Every migration runs in a transaction. Running `migrate` again only applies files that are not recorded yet.

## Connection settings

The runner reads `backend/.env` when present, then the process environment. Use one of these:

- `DATABASE_URL=postgresql://USER:PASSWORD@HOST:PORT/DBNAME?sslmode=require`
- `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME`

Do not put real passwords, keys or tokens in repository files. Put local values in `backend/.env` (ignored by git) or in your host's environment settings.

## Environments

Keep the database names and credentials separate per environment.

| Environment | `NODE_ENV` | Database name example | Migrations | Seed |
|---|---|---|---|---|
| Development | `development` | `sitetrackerpro_dev` | Allowed | Allowed with `SEED_PASSWORD` |
| Test | `test` | `sitetrackerpro_test` | Allowed | Allowed with `SEED_PASSWORD`; the name must end in `_test` |
| Production | `production` | `sitetrackerpro_v3_enhanced` | Allowed | Refused |

`seed` refuses `NODE_ENV=production`. It never prints or stores the seed password in the repository. The password comes from `SEED_PASSWORD` and must have at least 12 characters.

## Fresh database

```bash
# 1. Create an empty database (once)
createdb -h 127.0.0.1 -U postgres sitetrackerpro_dev

# 2. Apply the baseline schema and all migrations
DB_USER=postgres DB_PASSWORD='' DB_HOST=127.0.0.1 DB_PORT=5432 DB_NAME=sitetrackerpro_dev \
  node backend/scripts/db-setup.js migrate

# 3. Optional development seed (dev users, two projects, one sample CAD drawing)
NODE_ENV=development SEED_PASSWORD='choose-a-local-password' \
DB_USER=postgres DB_PASSWORD='' DB_HOST=127.0.0.1 DB_PORT=5432 DB_NAME=sitetrackerpro_dev \
  node backend/scripts/db-setup.js seed
```

Run the seed again safely: it updates the seed users, reuses existing seed projects and the sample drawing, and adds no duplicates.

## Test database

Use a separate database whose name ends in `_test`. The seed creates four users and two projects:

- `owner@test.example.com` role `analyst`, owns **CAD Test Project** with one sample drawing
- `other@test.example.com` role `analyst`, owns **Other Test Project**
- `viewer@test.example.com` role `viewer`
- `admin@test.example.com` role `admin`

All four users get the password from `SEED_PASSWORD`.

```bash
createdb -h 127.0.0.1 -U postgres sitetrackerpro_test
NODE_ENV=test SEED_PASSWORD='choose-a-test-password' \
DB_USER=postgres DB_PASSWORD='' DB_HOST=127.0.0.1 DB_PORT=5432 DB_NAME=sitetrackerpro_test \
  node backend/scripts/db-setup.js migrate
NODE_ENV=test SEED_PASSWORD='choose-a-test-password' \
DB_USER=postgres DB_PASSWORD='' DB_HOST=127.0.0.1 DB_PORT=5432 DB_NAME=sitetrackerpro_test \
  node backend/scripts/db-setup.js seed
```

Then run the real-database CAD authorization tests against the same settings:

```bash
TEST_DATABASE_URL='postgresql://postgres@127.0.0.1:5432/sitetrackerpro_test' \
TEST_SEED_PASSWORD='choose-a-test-password' TEST_API_PORT=3100 \
  npm --prefix backend run test:db
```

`backend/.env.example` has no real secrets. Copy it to `backend/.env` and fill in local values.

## Development seed (default profile)

With `NODE_ENV=development` (or unset), the seed creates:

- `analyst@dev.example.com` role `analyst`, owns **Dev CAD Project** with **Dev sample drawing**
- `other@dev.example.com` role `analyst`, owns **Dev Other Project**
- `viewer@dev.example.com` role `viewer`
- `admin@dev.example.com` role `admin`

## Add a migration

1. Create `database/migrations/NNNN_short_name.sql` with the next number (`0003_...`).
2. Make it safe to run again where practical (`IF NOT EXISTS`, `CREATE OR REPLACE`).
3. Run `node backend/scripts/db-setup.js migrate`.
4. Check `status` shows it as applied.

## What the runner applies on a fresh database

1. `0001` - `database/schema.sql`: users, projects, CAD drawings, market prices, audit, GIS, terrain and other tables plus indexes and views.
2. `0002` - CAD drawing constraints, JSONB validation trigger, and the `(project_id, updated_at DESC, id DESC)` list index.

The backend still calls `ensureCadDrawingsSchema` and `ensureMarketSchema` at startup for older databases. That keeps an existing deployment working, but the migration runner is the source of truth for a new database.
