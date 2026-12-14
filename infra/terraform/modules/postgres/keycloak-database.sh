#!/bin/sh
# Keycloak's own role and database on the shared instance (Phase 05.6). Runs
# once, from /docker-entrypoint-initdb.d, when a new data directory is
# initialized. The role is not a superuser, owns only its database and cannot
# connect to the application database.
set -eu
password_file=/run/secrets/keycloak_db_password
if [ ! -s "$password_file" ]; then
  echo "keycloak_db_password is missing: Keycloak's database was not created" >&2
  exit 1
fi
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\set keycloak_password `cat /run/secrets/keycloak_db_password`
CREATE ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'keycloak_password';
\unset keycloak_password
CREATE DATABASE keycloak OWNER keycloak ENCODING 'UTF8' TEMPLATE template0;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', current_database()) \gexec
SQL
