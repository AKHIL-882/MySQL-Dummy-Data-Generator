# DatabaseForge – MySQL & SQL Server Dummy Data Generator

Connect to **MySQL or Microsoft SQL Server** (you pick the engine first), create a database, design (or auto-generate) a relational schema and fill it with
millions of realistic, reproducible synthetic rows – with live progress, pause / resume / cancel,
retries, storage estimates, SQL dumps and an ER diagram.

| Layer | Tech |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, shadcn-style UI, Recharts, React Flow (`@xyflow/react`), TanStack Query, Zustand |
| Backend | Node.js 22, TypeScript, Express, `mysql2`, BullMQ + Redis, `ws` (WebSockets), Zod, pino |
| Infra | Docker, Docker Compose, nginx, Redis 7, optional MySQL 8.4 |

## Quick start (Docker)

```bash
cp .env.example .env        # optional – set APP_SECRET and passwords
docker compose up -d --build
```

* UI: <http://localhost:8080>  (API on :4000, bundled MySQL on host port 3307)
* A **Bundled MySQL** connection is created automatically on first start (root / `MYSQL_ROOT_PASSWORD`, default `forge_root`).
  A small `demo_source` database is seeded so you can try *Schema source → Existing database*.
* To use only your own servers: `docker compose up -d --build --scale mysql=0`
  (connect to a MySQL on your machine with host `host.docker.internal`).
* Persistent volumes: `backend_data` (connections, history, generated files), `redis_data`, `mysql_data`.

## Local development

```bash
# Redis is required for the job queue
docker run -d -p 6379:6379 redis:7-alpine

cd backend  && npm install && npm run dev     # http://localhost:4000
cd frontend && npm install && npm run dev     # http://localhost:5173 (proxies /api and /ws)
```

Backend env vars (see `backend/.env.example`): `PORT`, `REDIS_URL`, `APP_SECRET`, `DATA_DIR`, `FILES_DIR`,
`WORKER_CONCURRENCY`, `ALLOWED_DB_HOSTS`, `CORS_ORIGIN`, `BOOTSTRAP_DB_*`.

## Using it

1. **Connections** – add host/port/user/password/SSL/timeout, *Test*, save, edit, delete. Server version and status are shown.
2. **Database Generator** (wizard with live summary panel)
   1. Connection → 2. Database (check exists, create, select, charset/collation, SQL preview) →
   3. Schema (template, automatic 5/10/20/40/100/custom tables, import SQL, existing database, blank; per-table record counts) →
   4. Options (seed, batch size, parallel inserts, retries, create/drop tables) → 5. Review with storage estimate → 6. Live dashboard.
3. **Schema Designer** – edit tables, column types, generators, distributions, NULL rates, PK/FK/indexes/unique, one-to-one / one-to-many,
   many-to-many link tables, ER diagram, SQL preview, storage estimate.
4. **Generation History** – every job, per-table results, errors/retries, data preview, SQL dump export, truncate/drop cleanup, "run again".
5. **Settings** – theme, defaults, database cleanup.

Sample inputs: `sample/library.sql` (paste into *Import SQL*), `sample/connection.sample.json`, `sample/job.sample.json`.

## How generation works

* **Streaming, never in memory** – rows are produced per batch (default 2 000 rows, 1–8 parallel connections), inserted in one transaction per batch, then discarded.
* **Referential integrity by construction** – parent keys are computed (`offset + n`), so child FKs are drawn from the known key range
  without any lookup. Self-references only point to earlier rows; one-to-one uses the same index; many-to-many link tables get unique `(a, b)` pairs.
  FK/unique checks are disabled on the bulk-load session only because correctness is guaranteed upstream.
* **Reproducible** – every batch is seeded from `(seed, table, batchIndex)`; same seed + schema ⇒ same data in an empty database.
* **Fault tolerant** – transient errors (deadlock, lost connection, timeouts) are retried with exponential backoff; data/schema errors fail fast with a clear message.
  Pause/cancel flags live in Redis; progress is persisted so an interrupted job resumes after a restart (resumed batches use `INSERT IGNORE`).
* **Structured, JSON and binary data** – JSON documents of configurable size, BLOBs stored in the table or as files on disk (`FILES_DIR`, path stored in the column).
* **Estimates** – row size, table size, index overhead, JSON, BLOB and file storage, total and recommended free disk; recalculated on every change.

## API (selected)

`GET/POST /api/connections`, `POST /api/connections/test`, `GET /api/connections/:id/databases[/check]`,
`GET /api/connections/:id/databases/:db/{tables,schema,export}`, `POST /api/schema/{auto,import-sql,estimate,sql,scale}`,
`GET /api/templates/:id`, `POST /api/jobs`, `POST /api/jobs/:id/{pause,resume,cancel,rerun}`, `GET /api/jobs`, WebSocket `/ws`.

## Security notes

* Saved MySQL passwords are encrypted with AES-256-GCM using `APP_SECRET` and are never returned by the API. **Set a strong `APP_SECRET` before first use**; changing it later invalidates stored passwords.
* All identifiers are validated (`[A-Za-z0-9_$]{1,64}`) and quoted; values are parameterised; system schemas can't be dropped/truncated.
* The app has **no user authentication** – run it on a trusted network or behind a reverse proxy with auth. `ALLOWED_DB_HOSTS` restricts which hosts can be connected to.
* **SQL Server support:** choose the engine in step 1 of the generator (or when creating a connection). Tables are created in the `dbo` schema with
  `IDENTITY` keys, `NVARCHAR` text, `DATETIME2`, `BIT` and `VARBINARY(MAX)`; the DB-level collation replaces MySQL's charset. Opt-in bundled server:
  `docker compose --profile mssql up -d --build` (set `MSSQL_ACCEPT_EULA=Y` and `MSSQL_BOOTSTRAP_HOST=mssql` in `.env`). Notes: SQL Server forbids multiple
  cascade paths, so `ON DELETE CASCADE / SET NULL` is kept only on tables with a single foreign key (others become `NO ACTION`); the SQL importer also reads T-SQL;
  login must be SQL authentication (mixed mode) with `CREATE DATABASE` rights for new databases.
* Needs a MySQL account with `CREATE`, `INSERT`, `SELECT`, `DROP` (for cleanup) on the target database(s).

## Tests

```bash
cd backend && npm test                                   # unit tests
TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306 npm test    # + integration tests (generate, cancel, pause/resume, FK integrity)
cd frontend && npm run build                              # typecheck + production build
```

## Project layout

```
backend/src  config, store (JSON), schema (ddl, generators, templates, builder, estimator, sqlImport),
             services (connections, databases, jobs), worker (rowgen, runner, queue, control), routes, ws
frontend/src pages (6 sidebar sections), components (JobMonitor, TableEditor, SchemaViews, DatabaseTools …), lib, hooks
docker/      MySQL init scripts          sample/  sample SQL + JSON
```

## Known limitations

* Job/connection metadata is stored in a JSON file on the `backend_data` volume, so run a single backend instance.
* Generation targets integer or string single-column primary keys; composite keys are supported for link tables only.
* The SQL Server code paths are covered by unit tests only (DDL, literals, batching, import) – not yet run against a live SQL Server.
* The Docker build and the MySQL integration tests were not executed in the authoring environment (no Docker daemon / MySQL available) – run them once on your machine.

docker compose up -d --build
cloudflared tunnel --url http://localhost:8080
docker compose up -d --build backend
docker compose up -d --build frontend
https://numerous-inter-optional-standings.trycloudflare.com/