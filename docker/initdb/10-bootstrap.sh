#!/bin/sh
# First start of the demo database only: creates the two roles and the rosterline
# database from db/bootstrap.sql, with the passwords compose passes in.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_password="$ROSTERLINE_OWNER_PASSWORD" \
  -v app_password="$ROSTERLINE_APP_PASSWORD" \
  -f /rosterline/bootstrap.sql
