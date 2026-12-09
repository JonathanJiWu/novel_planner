"""Apply supabase_schema.sql to a real PostgreSQL database and check its behaviour.

Runs when NOVEL_PLANNER_TEST_POSTGRES_DSN points at a disposable PostgreSQL
server (CI starts one); otherwise it is skipped. Supabase's ``auth`` schema is
replaced by a minimal stand-in with the pieces the schema uses.
"""
from __future__ import annotations

import json
import os
import subprocess
import uuid

import pytest

from config import PROJECT_ROOT


DSN = os.getenv("NOVEL_PLANNER_TEST_POSTGRES_DSN", "")
pytestmark = pytest.mark.skipif(
    not DSN,
    reason="set NOVEL_PLANNER_TEST_POSTGRES_DSN to a disposable PostgreSQL database to test the Supabase schema",
)

SUPABASE_STAND_IN = """
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
"""
# No extra table grants here: like a Supabase project created after May 2026,
# the API roles can only use what supabase_schema.sql grants them.
ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"


def psql(sql: str, database: str | None = None) -> list[str]:
    target = DSN if database is None else DSN.rsplit("/", 1)[0] + f"/{database}"
    result = subprocess.run(
        ["psql", target, "-v", "ON_ERROR_STOP=1", "-q", "-At", "-c", sql],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    return [line for line in result.stdout.splitlines() if line]


@pytest.fixture
def database():
    name = f"novel_schema_{uuid.uuid4().hex[:12]}"
    psql(f"create database {name}")
    try:
        psql(SUPABASE_STAND_IN, name)
        yield name
    finally:
        psql(f"drop database {name} with (force)")


def apply_schema(database: str) -> None:
    psql((PROJECT_ROOT / "supabase_schema.sql").read_text(encoding="utf-8"), database)


def as_user(user_id: str, sql: str, role: str = "authenticated") -> str:
    return (
        f"begin; set local role {role}; "
        f"select set_config('request.jwt.claim.sub', '{user_id}', true); {sql}; commit;"
    )


def run_failing(database: str, sql: str) -> str:
    result = subprocess.run(
        ["psql", DSN.rsplit("/", 1)[0] + f"/{database}", "-v", "ON_ERROR_STOP=1", "-c", sql],
        capture_output=True,
        text=True,
    )
    assert result.returncode != 0, "expected the statement to be refused"
    return result.stderr


def test_schema_is_idempotent_and_creates_profiles(database):
    apply_schema(database)
    apply_schema(database)  # re-running after an upgrade must be safe
    psql(f"insert into auth.users (id, email, raw_user_meta_data) values ('{ALICE}', 'alice@example.com', '{{\"full_name\": \"Alice\"}}')", database)
    assert psql(f"select email, display_name from public.profiles where id = '{ALICE}'", database) == ["alice@example.com|Alice"]


def test_revisions_increment_and_guard_conditional_updates(database):
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com')", database)
    psql(f"insert into public.projects (owner_id, title, data) values ('{ALICE}', 'One', '{{}}')", database)
    assert psql(f"select revision from public.projects where owner_id = '{ALICE}'", database) == ["1"]

    psql(f"update public.projects set title = 'Two' where owner_id = '{ALICE}' and revision = 1", database)
    assert psql(f"select title, revision from public.projects where owner_id = '{ALICE}'", database) == ["Two|2"]

    stale = psql(
        f"with updated as (update public.projects set title = 'Stale' where owner_id = '{ALICE}' and revision = 1 returning 1) "
        "select count(*) from updated",
        database,
    )
    assert stale == ["0"]
    assert psql(f"select title from public.projects where owner_id = '{ALICE}'", database) == ["Two"]


def test_existing_rows_start_at_revision_one(database):
    # A project table created before revisions existed.
    psql(
        "create table public.projects (owner_id uuid primary key references auth.users(id) on delete cascade, "
        "title text not null, data jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), "
        "updated_at timestamptz not null default now())",
        database,
    )
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com')", database)
    psql(f"insert into public.projects (owner_id, title) values ('{ALICE}', 'Older project')", database)
    apply_schema(database)
    assert psql(f"select title, revision from public.projects where owner_id = '{ALICE}'", database) == ["Older project|1"]


def test_row_level_security_keeps_projects_private(database):
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com'), ('{BOB}', 'bob@example.com')", database)
    psql(as_user(ALICE, f"insert into public.projects (owner_id, title, data) values ('{ALICE}', 'Alice private', '{{}}')"), database)

    assert psql(as_user(BOB, "select count(*) from public.projects"), database)[-1] == "0"
    psql(as_user(BOB, f"update public.projects set title = 'Hijacked' where owner_id = '{ALICE}'"), database)
    assert psql(f"select title from public.projects where owner_id = '{ALICE}'", database) == ["Alice private"]

    refused = run_failing(database, as_user(BOB, f"insert into public.projects (owner_id, title, data) values ('{ALICE}', 'x', '{{}}')"))
    assert "row-level security" in refused


def test_signed_in_users_get_only_the_grants_the_app_needs(database):
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com')", database)
    # Without the schema's grants, a new Supabase project would refuse these with "permission denied".
    psql(as_user(ALICE, f"insert into public.projects (owner_id, title, data) values ('{ALICE}', 'Mine', '{{}}')"), database)
    psql(as_user(ALICE, f"update public.projects set title = 'Still mine' where owner_id = '{ALICE}'"), database)
    assert psql(as_user(ALICE, "select title from public.projects"), database)[-1] == "Still mine"
    assert "permission denied" in run_failing(database, as_user(ALICE, "delete from public.projects"))
    # Visitors who are not signed in cannot read any project.
    assert "permission denied" in run_failing(database, as_user(ALICE, "select * from public.projects", role="anon"))
    # The server's service role can list and delete projects for the Database admin page.
    psql("begin; set local role service_role; select count(*) from public.projects; commit;", database)


# --- Saving straight from the website or the Android app (no server) ---------------


def sql_text(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def save_call(revision: int, title: str, data: dict) -> str:
    return f"public.save_my_project({revision}, {sql_text(title)}, {sql_text(json.dumps(data))}::jsonb)"


def rpc(database: str, user_id: str, call: str, role: str = "authenticated"):
    """Call a function the way PostgREST does for a signed-in user; returns its JSON result."""
    rows = psql(as_user(user_id, f"select coalesce(({call})::text, 'null')", role), database)
    return json.loads(rows[-1])


def test_browser_saves_are_atomic_and_refuse_stale_revisions(database):
    apply_schema(database)
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com')", database)
    assert rpc(database, ALICE, "public.load_my_project()") is None

    first = rpc(database, ALICE, save_call(0, "First", {"title": "First", "answers": {"story_seed": "A lighthouse"}}))
    assert first["ok"] is True
    assert first["project"]["revision"] == 1
    assert first["project"]["owner_id"] == ALICE
    assert first["project"]["data"] == {"title": "First", "answers": {"story_seed": "A lighthouse"}}

    second = rpc(database, ALICE, save_call(1, "Second", {"title": "Second"}))
    assert second["ok"] is True and second["project"]["revision"] == 2

    # A tab or device still on revision 1 is refused and told what is stored now.
    stale = rpc(database, ALICE, save_call(1, "Stale", {"title": "Stale"}))
    assert stale == {"ok": False, "project": second["project"]}
    # A second "first save" (another device that never loaded the project) is refused too.
    again = rpc(database, ALICE, save_call(0, "Again", {"title": "Again"}))
    assert again["ok"] is False and again["project"]["title"] == "Second"

    stored = rpc(database, ALICE, "public.load_my_project()")
    assert (stored["title"], stored["revision"], stored["data"]) == ("Second", 2, {"title": "Second"})


def test_browser_functions_only_reach_the_callers_own_project(database):
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com'), ('{BOB}', 'bob@example.com')", database)
    rpc(database, ALICE, save_call(0, "Alice's novel", {"title": "Alice's novel"}))

    assert rpc(database, BOB, "public.load_my_project()") is None
    # Bob cannot update Alice's row, even with her revision number: he has no project yet.
    assert rpc(database, BOB, save_call(1, "Hijacked", {"title": "Hijacked"})) == {"ok": False, "project": None}
    bob = rpc(database, BOB, save_call(0, "Bob's novel", {"title": "Bob's novel"}))
    assert bob["ok"] is True and bob["project"]["owner_id"] == BOB
    assert rpc(database, ALICE, "public.load_my_project()")["title"] == "Alice's novel"

    # Visitors who are not signed in cannot call either function.
    assert "permission denied" in run_failing(database, as_user(ALICE, f"select {save_call(0, 'x', {})}", role="anon"))
    assert "permission denied" in run_failing(database, as_user(ALICE, "select public.load_my_project()", role="anon"))
    # A signed-in role without a user is refused with a clear message.
    assert "Sign in to save your project." in run_failing(database, as_user("", f"select {save_call(0, 'x', {})}"))


def test_browser_saves_enforce_the_project_limits(database):
    apply_schema(database)
    psql(f"insert into auth.users (id, email) values ('{ALICE}', 'alice@example.com')", database)
    for call, message in [
        (save_call(0, "x" * 201, {}), "The project name must have 1 to 200 characters."),
        (save_call(0, "   ", {}), "The project name must have 1 to 200 characters."),
        ("public.save_my_project(0, 'Title', '[]'::jsonb)", "The project must be a JSON object."),
        (
            "public.save_my_project(0, 'Title', jsonb_build_object('materials', repeat('a', 2000001)))",
            "The project is larger than 2 MB.",
        ),
    ]:
        assert message in run_failing(database, as_user(ALICE, f"select {call}"))
    assert rpc(database, ALICE, "public.load_my_project()") is None
