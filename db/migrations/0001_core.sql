-- Core schema: organizations, locations, people, shifts, and billing.
-- Every tenant table has row-level security with FORCE, so the table owner is held
-- to the same policies. The application connects as rosterline_app, which is not a
-- superuser and does not have BYPASSRLS.

create extension if not exists btree_gist;

create schema app;
revoke all on schema app from public;
grant usage on schema app to rosterline_app;

-- The organization of the current transaction. Set with set_config(..., true) so it
-- ends with the transaction. An empty setting (left behind on a pooled connection)
-- reads as no organization, which matches no rows.
create function app.current_org() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;
revoke all on function app.current_org() from public;
grant execute on function app.current_org() to rosterline_app;

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  time_zone text not null,
  created_at timestamptz not null default now()
);

create table locations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  unique (org_id, id)
);

create table people (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  display_name text not null check (length(display_name) between 1 and 120),
  unique (org_id, id)
);

-- The composite foreign keys stop a shift in one organization from pointing at a
-- location or person of another, even though foreign key checks ignore RLS.
create table shifts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  location_id uuid not null,
  person_id uuid not null,
  station text not null check (station in ('line', 'server', 'host', 'dish')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  check (ends_at > starts_at),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  constraint shifts_no_overlap exclude using gist (person_id with =, tstzrange(starts_at, ends_at) with &&)
);
create index shifts_org_start on shifts (org_id, starts_at);

-- Which organization owns which Stripe customer. No RLS and no privileges for the
-- application: it is reached only through the two functions below.
create table billing_customers (
  stripe_customer_id text primary key,
  org_id uuid not null unique references organizations (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table subscriptions (
  org_id uuid primary key references organizations (id) on delete cascade,
  stripe_subscription_id text not null unique,
  stripe_customer_id text not null references billing_customers (stripe_customer_id),
  status text not null,
  lookup_key text,
  plan text check (plan in ('starter', 'pro')),
  current_period_end timestamptz,
  cancel_at_period_end boolean not null,
  trial_end timestamptz,
  trial_will_end_notified_at timestamptz,
  state_fetched_at timestamptz not null,
  updated_at timestamptz not null default now()
);

-- One row per Stripe event id, written in the same transaction as the change it caused.
-- The application may insert but never read, update or delete. It inserts with a bare
-- ON CONFLICT DO NOTHING: naming the conflict column would need SELECT on it.
create table stripe_events (
  event_id text primary key,
  event_type text not null,
  org_id uuid references organizations (id) on delete set null,
  outcome text not null check (outcome in ('applied', 'stale', 'unmatched', 'conflict')),
  received_at timestamptz not null default now()
);

create function app.org_for_customer(customer_id text) returns uuid
  language sql stable security definer
  set search_path = pg_catalog, public
  as $$ select org_id from public.billing_customers where stripe_customer_id = customer_id $$;
revoke all on function app.org_for_customer(text) from public;
grant execute on function app.org_for_customer(text) to rosterline_app;

-- Links a Stripe customer to the organization of the current transaction.
-- Returns linked, already, conflict or unknown_org.
create function app.link_customer(customer_id text, org uuid) returns text
  language plpgsql security definer
  set search_path = pg_catalog, public
  as $$
  declare
    existing_org uuid;
    existing_customer text;
  begin
    if org is distinct from app.current_org() then
      raise exception 'organization does not match the transaction context' using errcode = '42501';
    end if;
    select b.org_id into existing_org from public.billing_customers b where b.stripe_customer_id = customer_id;
    if existing_org is not null then
      return case when existing_org = org then 'already' else 'conflict' end;
    end if;
    select b.stripe_customer_id into existing_customer from public.billing_customers b where b.org_id = org;
    if existing_customer is not null then
      return 'conflict';
    end if;
    if not exists (select 1 from public.organizations o where o.id = org) then
      return 'unknown_org';
    end if;
    -- A concurrent link of the same customer or the same organization lands here as
    -- "nothing inserted" instead of a unique violation; the re-read decides.
    insert into public.billing_customers (stripe_customer_id, org_id) values (customer_id, org) on conflict do nothing;
    if found then
      return 'linked';
    end if;
    select b.org_id into existing_org from public.billing_customers b where b.stripe_customer_id = customer_id;
    return case when existing_org = org then 'already' else 'conflict' end;
  end
  $$;
revoke all on function app.link_customer(text, uuid) from public;
grant execute on function app.link_customer(text, uuid) to rosterline_app;

alter table organizations enable row level security;
alter table organizations force row level security;
create policy org_isolation on organizations
  using (id = app.current_org()) with check (id = app.current_org());

alter table locations enable row level security;
alter table locations force row level security;
create policy org_isolation on locations
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table people enable row level security;
alter table people force row level security;
create policy org_isolation on people
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table shifts enable row level security;
alter table shifts force row level security;
create policy org_isolation on shifts
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table subscriptions enable row level security;
alter table subscriptions force row level security;
create policy org_isolation on subscriptions
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table stripe_events enable row level security;
alter table stripe_events force row level security;
create policy record_event on stripe_events for insert
  with check (org_id is null or org_id = app.current_org());

grant select, insert, update, delete on organizations, locations, people, shifts to rosterline_app;
grant select, insert, update on subscriptions to rosterline_app;
grant insert on stripe_events to rosterline_app;
