#!/bin/sh
# Runs once, when the postgres_data volume is empty (docker-entrypoint-initdb.d), as the
# bootstrap superuser aw_new_owner. Creates the two least-privilege login roles:
#   aw_new_migrator  owns schema `app`; runs migrations and the catalogue seed (DDL)
#   aw_new_app       used by the API; SELECT/INSERT/UPDATE/DELETE only, granted by the migrate
#                    script after each migration (no DDL, no TRUNCATE)
# Passwords come from deploy/.env and are never written to Git or to the image.
set -eu

: "${AW_MIGRATOR_PASSWORD:?AW_MIGRATOR_PASSWORD must be set in deploy/.env}"
: "${AW_APP_PASSWORD:?AW_APP_PASSWORD must be set in deploy/.env}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v dbname="$POSTGRES_DB" \
  -v migrator_password="$AW_MIGRATOR_PASSWORD" \
  -v app_password="$AW_APP_PASSWORD" <<'SQL'
CREATE ROLE aw_new_migrator LOGIN PASSWORD :'migrator_password';
CREATE ROLE aw_new_app LOGIN PASSWORD :'app_password';

REVOKE ALL ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE :"dbname" TO aw_new_migrator, aw_new_app;
GRANT CREATE ON DATABASE :"dbname" TO aw_new_migrator;

-- Nothing lives in `public`; all tables are in schema `app` (created by migration 0000).
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL
