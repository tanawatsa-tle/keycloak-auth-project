#!/bin/sh
set -eu

cd "$(dirname "$0")"
if [ ! -f .env ]; then
  umask 077
  password=$(openssl rand -hex 24)
  (set -C; printf 'PGPASSWORD=%s\n' "$password" > .env)
fi

password=$(sed -n 's/^PGPASSWORD=//p' .env)
if ! printf '%s\n' "$password" | grep -Eq '^[0-9a-f]{48}$' ||
   [ "${#password}" -ne 48 ]; then
  echo 'Expected one generated PGPASSWORD in postgres-mcp/.env.' >&2
  exit 1
fi

docker compose exec -T postgres sh -c \
  'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<SQL
BEGIN;
SELECT 'CREATE ROLE mcp_reader' WHERE NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = 'mcp_reader'
) \gexec
ALTER ROLE mcp_reader WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS PASSWORD '$password';
ALTER ROLE mcp_reader SET default_transaction_read_only = off;
GRANT CONNECT ON DATABASE my_database TO mcp_reader;
GRANT USAGE ON SCHEMA public TO mcp_reader;
SELECT format(
  'GRANT USAGE ON SCHEMA %I TO mcp_reader;
   GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA %I TO mcp_reader;
   GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO mcp_reader',
  nspname, nspname, nspname
)
FROM pg_namespace
WHERE nspname IN ('emr', 'facility', 'hr', 'master', 'orders')
\gexec
COMMIT;
SQL
