-- Creates the two roles and the database. Run once, as a superuser, with psql:
--
--   psql "$SUPERUSER_URL" -v ON_ERROR_STOP=1 \
--     -v owner_password="..." -v app_password="..." -f db/bootstrap.sql
--
-- rosterline_owner owns the schema and runs the migrations.
-- rosterline_app is what the application connects as: no superuser, no BYPASSRLS,
-- so every row it reads or writes goes through the row-level security policies.
-- Running it again keeps the roles and resets their passwords.

select format('create role rosterline_owner login password %L', :'owner_password')
  where not exists (select from pg_roles where rolname = 'rosterline_owner') \gexec
select format('create role rosterline_app login password %L', :'app_password')
  where not exists (select from pg_roles where rolname = 'rosterline_app') \gexec

alter role rosterline_owner with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password :'owner_password';
alter role rosterline_app with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit password :'app_password';

select 'create database rosterline owner rosterline_owner'
  where not exists (select from pg_database where datname = 'rosterline') \gexec

revoke all on database rosterline from public;
grant connect on database rosterline to rosterline_app;
