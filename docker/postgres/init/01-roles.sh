#!/bin/sh
# Runs once, when the Postgres volume is first created (docker-entrypoint-initdb.d).
# Creates the application roles and the dev, test and e2e databases.
# Table grants and RLS policies live in Prisma migrations, not here.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$DB_OWNER_PASSWORD" -v app_pw="$DB_APP_PASSWORD" \
  -v platform_pw="$DB_PLATFORM_PASSWORD" -v ingest_pw="$DB_INGEST_PASSWORD" \
  -v login_pw="$DB_LOGIN_PASSWORD" <<'SQL'
-- Owns the schema and runs migrations. Not a superuser, so FORCE ROW LEVEL SECURITY applies to it.
-- CREATEDB is needed for Prisma's shadow database during `prisma migrate dev`.
CREATE ROLE jantrik_owner LOGIN CREATEDB NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_pw';

-- Runtime role used by the API. Never owns tables, can never bypass RLS.
CREATE ROLE jantrik_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';

-- Owns the narrow SECURITY DEFINER auth functions (login lookup, memberships, tenant by slug).
-- NOLOGIN and NOBYPASSRLS: it only sees rows through explicit `TO jantrik_auth` policies.
-- jantrik_owner may SET ROLE to it (needed to hand function ownership over in migrations) but
-- does NOT inherit it: otherwise the `TO jantrik_auth` policies would let the owner see every
-- row and defeat FORCE ROW LEVEL SECURITY.
CREATE ROLE jantrik_auth NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_auth TO jantrik_owner WITH INHERIT FALSE, SET TRUE;

-- Owns search_student_ids(): runs the trigram search outside RLS (non-LEAKPROOF ILIKE cannot use
-- an index under RLS) and filters by the current tenant explicitly. Same rules as jantrik_auth.
CREATE ROLE jantrik_search NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_search TO jantrik_owner WITH INHERIT FALSE, SET TRUE;

-- Owns the platform_* SECURITY DEFINER functions (Jantrik's own super admins): platform login and
-- sessions, the platform audit log, and institute metadata and usage counts. Never tenant rows
-- such as students or guardians. Same rules as jantrik_auth.
CREATE ROLE jantrik_platform NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_platform TO jantrik_owner WITH INHERIT FALSE, SET TRUE;

-- Runtime role of the API's platform module only (DATABASE_PLATFORM_URL). It may run the
-- platform_* functions and nothing else: no table grants and NOT a member of jantrik_app, so it
-- can never read an institute's rows. jantrik_app in turn cannot run the platform functions, so
-- an SQL injection on either side stays on that side. Schema USAGE comes from a migration.
CREATE ROLE jantrik_platform_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'platform_pw';

-- Owns the ingest_* SECURITY DEFINER functions (the ZKTeco device receiver): device lookup by
-- serial number and the writes of punches. Same rules as jantrik_auth.
CREATE ROLE jantrik_ingest NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_ingest TO jantrik_owner WITH INHERIT FALSE, SET TRUE;
-- Owns the three admission_* SECURITY DEFINER functions of the public admission form (sprint 1
-- P3b): the slug's institute, its open classes, applications. Same rules as jantrik_auth;
-- jantrik_app may run the functions but is NOT a member of this role.
CREATE ROLE jantrik_admission NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_admission TO jantrik_owner WITH INHERIT FALSE, SET TRUE;
-- Owns payment_signal_record, the one function behind the gateway's public return and IPN routes
-- (sprint 1 P7a2): the slug's institute, the intent by our own tran_id, the signal stored. Same
-- rules as jantrik_auth; jantrik_app may run the function but is NOT a member of this role.
CREATE ROLE jantrik_payments NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_payments TO jantrik_owner WITH INHERIT FALSE, SET TRUE;
-- Owns document_verify, the one function behind the public document verification page (sprint 1
-- P9a): one register row by the hash of its code, the S32 fields only. Same rules as jantrik_auth;
-- jantrik_app may run the function but is NOT a member of this role.
CREATE ROLE jantrik_verify NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT jantrik_verify TO jantrik_owner WITH INHERIT FALSE, SET TRUE;

-- Runtime role of the device receiver only (DATABASE_INGEST_URL). It may run the ingest_*
-- functions and nothing else: no table grants and NOT a member of jantrik_app, so a device
-- request can never read an institute's rows. Schema USAGE comes from a migration.
CREATE ROLE jantrik_ingest_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'ingest_pw';
-- Its statements stop after 5 s (decision #79); the receiver's pool sends the same limit.
ALTER ROLE jantrik_ingest_app SET statement_timeout = '5s';

-- Runtime role of the password login only (DATABASE_LOGIN_URL, P1-J). It may run one function,
-- auth_find_user_for_password_login, and nothing else: no table grants and NOT a member of
-- jantrik_app. jantrik_app may not run that function, so an SQL injection in an institute
-- request never reaches a password hash. Schema USAGE comes from a migration.
CREATE ROLE jantrik_login_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'login_pw';

CREATE DATABASE jantrik OWNER jantrik_owner;
CREATE DATABASE jantrik_test OWNER jantrik_owner;
-- The API tests' own database (apps/api/vitest.config.ts, DATABASE_URL_API_TEST): CI runs them
-- at the same time as the db package's tests, which use jantrik_test.
CREATE DATABASE jantrik_api_test OWNER jantrik_owner;
-- Playwright end-to-end tests (seeded demo data).
CREATE DATABASE jantrik_e2e OWNER jantrik_owner;
SQL

for db in jantrik jantrik_test jantrik_api_test jantrik_e2e; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" <<'SQL'
ALTER SCHEMA public OWNER TO jantrik_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO jantrik_app;
-- No temporary objects for the runtime logins, as in production (P1-J8 review, docs/database.md →
-- The request context). The owner keeps the right.
SELECT format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SQL
done
