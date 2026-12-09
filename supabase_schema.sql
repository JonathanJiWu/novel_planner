-- Novel Architect schema for Supabase. Safe to re-run: every statement is idempotent.
-- Run it in the Supabase SQL editor on first setup and again after upgrading the app.

create table if not exists public.projects (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  title text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'),
    new.raw_user_meta_data->>'avatar_url'
  )
  on conflict (id) do update set
    email = excluded.email,
    display_name = excluded.display_name,
    avatar_url = excluded.avatar_url,
    updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function public.handle_new_auth_user();

alter table public.projects enable row level security;

drop policy if exists "Users can read their own project" on public.projects;
create policy "Users can read their own project"
  on public.projects for select
  using (auth.uid() = owner_id);

drop policy if exists "Users can insert their own project" on public.projects;
create policy "Users can insert their own project"
  on public.projects for insert
  with check (auth.uid() = owner_id);

drop policy if exists "Users can update their own project" on public.projects;
create policy "Users can update their own project"
  on public.projects for update
  using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id);

-- Revision tracking (added in 1.1). The API saves with
--   PATCH /projects?owner_id=eq.<id>&revision=eq.<revision the browser edited>
-- so a stale browser tab cannot silently overwrite newer work. Existing rows
-- start at revision 1; every update increments the revision.
alter table public.projects add column if not exists revision bigint not null default 1;

create or replace function public.bump_project_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists projects_bump_revision on public.projects;
create trigger projects_bump_revision
  before update on public.projects
  for each row execute function public.bump_project_revision();

-- Data API access. Since May 2026 Supabase no longer exposes new tables to the
-- Data API automatically, so grant exactly what the app uses. Signed-in users
-- still reach only their own rows through the Row Level Security policies
-- above; visitors who are not signed in get no table access at all; the
-- server's service role is used by the Database admin page.
grant usage on schema public to anon, authenticated, service_role;
revoke all on public.projects, public.profiles from anon;
grant select, insert, update on public.projects to authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.projects to service_role;
grant select on public.profiles to service_role;

-- Saving straight from the website or the Android app, with no Novel Architect
-- server (version 1.2). Both functions run as the signed-in person (security
-- invoker), so the Row Level Security policies above still apply.
--
-- save_my_project stores the project only if it is based on the revision the
-- person edited (0 for a first save), so a stale tab or another device can
-- never silently overwrite newer work. It returns {"ok": true, "project": row},
-- or {"ok": false, "project": the stored row or null} on such a conflict.
create or replace function public.save_my_project(expected_revision bigint, new_title text, new_data jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  saved public.projects;
begin
  if me is null then
    raise exception 'Sign in to save your project.' using errcode = '42501';
  end if;
  if new_title is null or char_length(btrim(new_title)) = 0 or char_length(new_title) > 200 then
    raise exception 'The project name must have 1 to 200 characters.' using errcode = '22023';
  end if;
  if new_data is null or jsonb_typeof(new_data) <> 'object' then
    raise exception 'The project must be a JSON object.' using errcode = '22023';
  end if;
  if octet_length(new_data::text) > 2000000 then
    raise exception 'The project is larger than 2 MB.' using errcode = '54000';
  end if;
  if coalesce(expected_revision, 0) = 0 then
    insert into public.projects (owner_id, title, data)
    values (me, new_title, new_data)
    on conflict (owner_id) do nothing
    returning * into saved;
  else
    update public.projects
       set title = new_title, data = new_data
     where owner_id = me and revision = expected_revision
    returning * into saved;
  end if;
  if found then
    return jsonb_build_object('ok', true, 'project', to_jsonb(saved));
  end if;
  select * into saved from public.projects where owner_id = me;
  return jsonb_build_object('ok', false, 'project', case when found then to_jsonb(saved) end);
end;
$$;

-- load_my_project returns the signed-in person's project row, or null.
create or replace function public.load_my_project()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select to_jsonb(p) from public.projects p where p.owner_id = auth.uid();
$$;

-- Functions are executable by everyone by default: only signed-in users may call these.
revoke all on function public.save_my_project(bigint, text, jsonb) from public, anon;
revoke all on function public.load_my_project() from public, anon;
grant execute on function public.save_my_project(bigint, text, jsonb) to authenticated;
grant execute on function public.load_my_project() to authenticated;
