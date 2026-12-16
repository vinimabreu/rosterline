-- Identity (users, sessions, memberships, invites), per-organization policy and
-- coverage rules, and the insert-only log of published weeks.
--
-- Lookups that run before an organization is known (login by email, session by
-- token) go through SECURITY DEFINER functions over tables the application cannot
-- read directly. A signed-in user may read their own memberships across
-- organizations; every other tenant row still needs app.org_id.

create function app.current_user_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
revoke all on function app.current_user_id() from public;
grant execute on function app.current_user_id() to rosterline_app;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email) and length(email) between 3 and 254 and position('@' in email) > 1),
  display_name text not null check (length(display_name) between 1 and 120),
  password_hash text not null check (password_hash like 'scrypt$%'),
  created_at timestamptz not null default now()
);

create table sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references users (id) on delete cascade,
  org_id uuid not null references organizations (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user on sessions (user_id);

create table memberships (
  org_id uuid not null references organizations (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('owner', 'manager', 'staff')),
  person_id uuid,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id),
  unique (org_id, person_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete set null (person_id)
);
create index memberships_user on memberships (user_id);

-- The link carries the organization id next to the secret, so accepting an invite can
-- set the organization context first and then find the invite under RLS.
create table invites (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  org_id uuid not null references organizations (id) on delete cascade,
  role text not null check (role in ('manager', 'staff')),
  person_id uuid,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references users (id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

create table org_policies (
  org_id uuid primary key references organizations (id) on delete cascade,
  min_rest_minutes integer not null default 600 check (min_rest_minutes between 0 and 1440),
  weekly_yellow_minutes integer not null default 2400 check (weekly_yellow_minutes between 60 and 10080),
  weekly_red_minutes integer not null default 3000 check (weekly_red_minutes between 60 and 10080),
  lunch_start time not null default '11:00',
  lunch_end time not null default '15:00',
  dinner_start time not null default '17:00',
  dinner_end time not null default '22:00',
  check (weekly_red_minutes >= weekly_yellow_minutes)
);

create table coverage_rules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  location_id uuid not null,
  station text not null check (station in ('line', 'server', 'host', 'dish')),
  daypart text not null check (daypart in ('lunch', 'dinner')),
  min_staff integer not null check (min_staff between 0 and 50),
  weekdays smallint[] check (weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[] and cardinality(weekdays) between 1 and 7),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);
create index coverage_rules_location on coverage_rules (org_id, location_id);

-- One row per publish. Rows are never updated or deleted; staff read the latest
-- snapshot for their location and week, so later draft edits stay invisible to them
-- until the next publish.
create table week_publications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  location_id uuid not null,
  week_start date not null check (extract(isodow from week_start) = 1),
  published_by uuid not null references users (id),
  published_at timestamptz not null default now(),
  override_reason text check (override_reason is null or length(btrim(override_reason)) >= 10),
  acknowledged_yellow boolean not null,
  red_count integer not null,
  yellow_count integer not null,
  findings jsonb not null,
  shifts_snapshot jsonb not null,
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);
create index week_publications_lookup on week_publications (org_id, location_id, week_start, published_at desc);

alter table shifts add column updated_at timestamptz not null default now();

-- Row-level security.

drop policy org_isolation on organizations;
create policy org_read on organizations for select
  using (id = app.current_org() or id in (select m.org_id from memberships m where m.user_id = app.current_user_id()));
create policy org_insert on organizations for insert with check (id = app.current_org());
create policy org_update on organizations for update using (id = app.current_org()) with check (id = app.current_org());
create policy org_delete on organizations for delete using (id = app.current_org());

alter table memberships enable row level security;
alter table memberships force row level security;
create policy membership_read on memberships for select
  using (org_id = app.current_org() or user_id = app.current_user_id());
create policy membership_insert on memberships for insert with check (org_id = app.current_org());
create policy membership_update on memberships for update
  using (org_id = app.current_org()) with check (org_id = app.current_org());
create policy membership_delete on memberships for delete using (org_id = app.current_org());

alter table invites enable row level security;
alter table invites force row level security;
create policy org_isolation on invites
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table org_policies enable row level security;
alter table org_policies force row level security;
create policy org_isolation on org_policies
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table coverage_rules enable row level security;
alter table coverage_rules force row level security;
create policy org_isolation on coverage_rules
  using (org_id = app.current_org()) with check (org_id = app.current_org());

alter table week_publications enable row level security;
alter table week_publications force row level security;
create policy publication_read on week_publications for select using (org_id = app.current_org());
create policy publication_insert on week_publications for insert with check (org_id = app.current_org());

grant select, insert, update, delete on memberships to rosterline_app;
grant select, insert, update on invites to rosterline_app;
grant select, insert, update on org_policies to rosterline_app;
grant select, insert, update, delete on coverage_rules to rosterline_app;
grant select, insert on week_publications to rosterline_app;

-- Functions for the steps that happen before an organization is known.

create function app.create_user(new_email text, new_name text, new_hash text) returns uuid
  language plpgsql security definer
  set search_path = pg_catalog, public
  as $$
  declare
    created uuid;
  begin
    insert into public.users (email, display_name, password_hash)
      values (lower(btrim(new_email)), btrim(new_name), new_hash)
      on conflict (email) do nothing
      returning id into created;
    return created; -- null when the email is already registered
  end
  $$;

create function app.login_lookup(lookup_email text) returns table (user_id uuid, password_hash text, display_name text)
  language sql stable security definer
  set search_path = pg_catalog, public
  as $$ select u.id, u.password_hash, u.display_name from public.users u where u.email = lower(btrim(lookup_email)) $$;

-- Creates a session for the organization of the current transaction, only if the
-- user belongs to it.
create function app.create_session(new_token_hash text, for_user uuid, ttl interval) returns boolean
  language plpgsql security definer
  set search_path = pg_catalog, public
  as $$
  begin
    if app.current_org() is null then
      raise exception 'no organization in the transaction context' using errcode = '42501';
    end if;
    if not exists (select 1 from public.memberships m where m.org_id = app.current_org() and m.user_id = for_user) then
      return false;
    end if;
    delete from public.sessions where user_id = for_user and expires_at < now();
    insert into public.sessions (token_hash, user_id, org_id, expires_at)
      values (new_token_hash, for_user, app.current_org(), now() + ttl);
    return true;
  end
  $$;

create function app.session_lookup(lookup_hash text) returns table (user_id uuid, org_id uuid, display_name text)
  language sql stable security definer
  set search_path = pg_catalog, public
  as $$
    select s.user_id, s.org_id, u.display_name
      from public.sessions s join public.users u on u.id = s.user_id
     where s.token_hash = lookup_hash and s.expires_at > now()
  $$;

create function app.delete_session(lookup_hash text) returns void
  language sql security definer
  set search_path = pg_catalog, public
  as $$ delete from public.sessions where token_hash = lookup_hash $$;

-- The Stripe customer of the organization in the transaction context.
create function app.customer_for_current_org() returns text
  language sql stable security definer
  set search_path = pg_catalog, public
  as $$ select b.stripe_customer_id from public.billing_customers b where b.org_id = app.current_org() $$;

revoke all on function app.create_user(text, text, text) from public;
revoke all on function app.login_lookup(text) from public;
revoke all on function app.create_session(text, uuid, interval) from public;
revoke all on function app.session_lookup(text) from public;
revoke all on function app.delete_session(text) from public;
revoke all on function app.customer_for_current_org() from public;
grant execute on function app.create_user(text, text, text) to rosterline_app;
grant execute on function app.login_lookup(text) to rosterline_app;
grant execute on function app.create_session(text, uuid, interval) to rosterline_app;
grant execute on function app.session_lookup(text) to rosterline_app;
grant execute on function app.delete_session(text) to rosterline_app;
grant execute on function app.customer_for_current_org() to rosterline_app;
