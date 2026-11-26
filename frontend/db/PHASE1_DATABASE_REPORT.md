# Phase 1 database foundation report

**Status: prepared for review; not applied to any database.** The schema foundation covers the 33 tables in the previously captured local MariaDB schema snapshot. It is not approved for production data migration until the unverified items below are resolved.

## Safety boundary observed

- No database was contacted during this phase. No database rows, user data, password hashes, credentials, or secrets were read or changed.
- No Neon, Cloudflare, or Vercel resource was created or accessed. No packages were installed. The PHP backend, frontend source/UI, and production settings were not modified.
- The DDL is based on the earlier local-only `information_schema` snapshot and checked-in SQL migrations. It is not evidence of the current production schema.

## Deliverables created

- [`migrations/0001_initial_schema.sql`](./migrations/0001_initial_schema.sql) — one transaction creating the schema, indexes, foreign keys, timestamp function/triggers, and recording `0001_initial_schema` in `schema_migrations`.
- [`schema-manifest.json`](./schema-manifest.json) — expected tables, columns, primary keys, indexes, and foreign keys for offline comparison.
- [`scripts/verify-schema.mjs`](./scripts/verify-schema.mjs) — dependency-free static checker; it reads only the SQL and manifest and does not read environment variables or connect to any database.
- [`MYSQL_TO_POSTGRES_MAPPING.md`](./MYSQL_TO_POSTGRES_MAPPING.md) — column-by-column type mapping, defaults/nullability notation, indexes, relationships, and compatibility decisions.

## Inventory prepared

| Item | Prepared count | Result |
|---|---:|---|
| Tables | 33 | All snapshot table names represented |
| Columns | 300 | Every manifest column appears in the migration in source order |
| Primary keys | 33 | One per table |
| Explicit indexes | 53 | Snapshot indexes plus functional indexes to approximate case-insensitive source uniqueness |
| Foreign keys | 18 | All relationships from the local metadata snapshot represented |
| `updated_at` triggers | 20 | Replaces MySQL `ON UPDATE CURRENT_TIMESTAMP` behavior for those columns |
| Legacy expiry update triggers | 0 | Intentionally omitted: active Node auth does not use either legacy table, and unrelated updates must not renew credential expiry |

Tables covered: `admissions`, `admission_applications`, `api_action_limits`, `api_email_outbox`, `api_email_requests`, `api_email_tokens`, `api_google_accounts`, `api_login_attempts`, `api_registration_claims`, `api_sessions`, `audit_logs`, `careers`, `certificates`, `contact_messages`, `courses`, `course_categories`, `course_schedules`, `documents`, `email_verifications`, `enrollments`, `gallery`, `health`, `homecare_requests`, `homecare_services`, `job_applications`, `news`, `notifications`, `partnership_requests`, `password_resets`, `private_files`, `schema_migrations`, `site_settings`, and `student_profiles`.

The mapping document lists every column and its MySQL-to-PostgreSQL type. Defaults, nullable columns, enum values, JSON checks, key relationships, and index semantics are represented. Unsigned integer ranges use PostgreSQL checks. Auto-increment columns use numeric IDs with owned sequences. MySQL enum values become checked text fields. JSON-validated text becomes `JSONB`. A trigger updates `updated_at` values.

## Existing code and migration dependencies

The current PHP API uses PDO MySQL and MySQL-specific query behavior. A later Node API phase must translate, not copy, constructs such as `INSERT IGNORE`, `ON DUPLICATE KEY UPDATE`, `DATE_ADD`, `DATE_SUB`, `TIMESTAMPDIFF`, `UNIX_TIMESTAMP`, `UTC_TIMESTAMP`, `NOW()`, `lastInsertId()`, backtick-quoted identifiers, `information_schema` queries, MySQL error numbers, `FOR UPDATE`, and `LIMIT ... FOR UPDATE`. The existing PHP migrations are additive MariaDB migrations and are not executable on PostgreSQL.

## Unverified schema details and blocking review items

1. **Production database source:** no production connection or environment was inspected. The local snapshot may not match production. Confirm the authoritative database and compare its schema through an owner-approved, read-only process before any data migration.
2. **`api_sessions` source variants (reconciled at the application-contract level in Phase 6):** migration 003 defines the fresh-install MariaDB table with `token_hash` as primary key and no `id`; the captured local snapshot has an auto-increment `id` primary key plus unique `token_hash`. `CREATE TABLE IF NOT EXISTS` leaves an already-existing table unchanged, so this is schema drift from an older table, not evidence that migration 003 altered it. PHP only inserts/selects/deletes by `user_id` and `token_hash`. Phase 6 removed the Node API's unnecessary `RETURNING s.id` dependency. The PostgreSQL draft retains the captured `id` column and unique token hash; both source variants satisfy the shared runtime contract. The exact installed/production primary key still requires read-only verification before data migration.
3. **Foreign-key actions:** a later read-only audit of the local XAMPP MariaDB 10.4.32 source confirmed all 18 delete/update actions. The PostgreSQL draft now specifies each action explicitly. This is evidence for that local database only; compare production through a separately approved read-only process before migration.
4. **Unsigned auto-ID maximum:** the local read-only audit found current `MAX(id)` values no higher than 83 and `AUTO_INCREMENT` counters no higher than 97 (many tables are empty). The migration retains `NUMERIC(20,0)` columns and signed `BIGINT NO CYCLE` sequences, adds a signed-maximum check to all 27 generated-ID columns, and rejects out-of-range imported/manual IDs. At import, preserve the source counter and require the next sequence value to exceed the imported maximum. If production exceeds signed `BIGINT`, stop and approve another allocator before migration.
5. **Collation equivalence:** source tables use `utf8mb4_unicode_ci` and `utf8mb4_general_ci`. Functional `lower(...)` indexes approximate case-insensitive uniqueness, including email; they do not reproduce every Unicode/accent comparison. Preflight duplicate/conflict checks and confirm the desired collation policy.
6. **Expiry behavior:** local MariaDB has `ON UPDATE CURRENT_TIMESTAMP` on the two legacy expiry columns and zero SQL triggers. Active Node auth/frontend source does not reference `email_verifications` or `password_resets`; it uses `api_email_tokens`. PostgreSQL refresh triggers are omitted for the unused legacy tables. Active `api_email_tokens` SQL is unchanged.
7. **Timestamp zone:** local MariaDB reports session/global timezone `SYSTEM`, system zone `Africa/Johannesburg`, current offset `+02:00`. This does not establish the historical zone or meaning of stored `DATETIME` values. Export source `TIMESTAMP` values as UTC instants under a controlled UTC session; preserve `DATETIME` as timezone-naive unless authoritative historical evidence establishes another interpretation.
8. **JSON and long text:** JSONB validates and normalizes JSON; it does not retain formatting/key order. PostgreSQL `TEXT` has a lower theoretical maximum than MySQL `LONGTEXT`. Preflight values before future import.
9. **Unique nullable enrollment key:** verify synthetic duplicate rows with `schedule_id=NULL` against desired enrollment semantics before relying on cross-engine uniqueness equivalence.
10. **Existing indexes with generic names:** MySQL allows index names scoped by table; PostgreSQL index names are schema-scoped. Names were table-prefixed where required while retaining indexed columns and uniqueness.

## Validation performed

| Check | Result |
|---|---|
| `node frontend/db/scripts/verify-schema.mjs` | Run during final validation below; 153 structural assertions passed. It checks 33 tables, 300 columns, 33 PKs, 53 indexes, 18 foreign keys, 27 sequences, 20 `updated_at` triggers, and 2 expiry triggers. |
| `node --check frontend/db/scripts/verify-schema.mjs` | **PASS** — JavaScript syntax. |
| `schema-manifest.json` parse/count | **PASS** — valid JSON; 33 tables and 300 columns. |
| PostgreSQL server/parser execution | **NOT TESTED** — `psql`, `postgres`, and `pg_ctl` are not available in this workspace. No database was contacted and no PostgreSQL parser dependency was installed. |
| Synthetic row insert/constraint test | **NOT TESTED** — requires a PostgreSQL runtime; no database or test rows were created. |
| Data migration, API/auth tests, frontend tests | **NOT RUN** — outside Phase 1 and no application implementation was changed. |

The static checker validates structure and consistency; it cannot prove PostgreSQL server syntax, runtime semantics, or data compatibility. Run the migration against a disposable PostgreSQL staging database and add synthetic constraint tests before any real-data copy.

## Follow-up local source audit (read-only)

The later audit connected only to the local XAMPP `giranezahealth` database, used read-only transactions for metadata and aggregate queries, and did not read account fields or rows. `INFORMATION_SCHEMA` confirmed 33 tables and an exact table/column-name match with the manifest; it found 18 foreign keys and no triggers. The PostgreSQL foreign-key actions now match that local source DDL.

The generated-ID aggregate and next-value metadata were:

| Table | MAX(id) | MariaDB AUTO_INCREMENT next value |
|---|---:|---:|
| admissions | empty | 1 |
| admission_applications | empty | 1 |
| api_email_outbox | 8 | 9 |
| api_email_tokens | empty | 14 |
| api_login_attempts | empty | 97 |
| api_sessions | 67 | 68 |
| audit_logs | 31 | 32 |
| careers | empty | 1 |
| certificates | empty | 1 |
| contact_messages | empty | 3 |
| courses | 46 | 48 |
| course_categories | 5 | 94 |
| course_schedules | 34 | 35 |
| documents | empty | 1 |
| email_verifications | empty | 22 |
| enrollments | 1 | 4 |
| gallery | empty | 1 |
| health | 83 | 97 |
| homecare_requests | empty | 2 |
| homecare_services | empty | 1 |
| job_applications | empty | 1 |
| news | empty | 3 |
| notifications | 1 | 2 |
| partnership_requests | empty | 2 |
| private_files | 2 | 3 |
| site_settings | 2 | 4 |
| student_profiles | 52 | 66 |

These are aggregate metadata only, not account records. Recheck counters and maxima against the approved migration source immediately before import; these local values are not production values. Set each target sequence so its next value is at least the source `AUTO_INCREMENT` value and greater than the imported maximum. Column checks and non-cycling sequences prevent generated IDs from exceeding signed `BIGINT`.

For timestamps, present-day server settings do not establish historical timezone semantics. Export `TIMESTAMP` under a controlled UTC source session; preserve `DATETIME` as naive until a documented, authoritative interpretation exists.

## Next safe step

Before applying this draft, verify the authoritative source schema and installed session variant, confirm foreign-key actions, expiry behavior, and collation policy, then run the migration in disposable PostgreSQL staging and validate it with PostgreSQL plus synthetic fixtures. Phase 6 resolved the code dependency on the optional session `id`; it did not inspect or alter any database. Do not import real records until an owner-approved backup and data-mapping rehearsal are available.
