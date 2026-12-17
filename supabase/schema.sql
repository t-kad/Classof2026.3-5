create table if not exists public.posts (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('memory', 'letter')),
    nickname text not null check (
        nickname = btrim(nickname)
        and char_length(nickname) between 1 and 20
    ),
    month_key text,
    event text not null default '',
    body text not null check (
        body = btrim(body)
        and char_length(body) between 1 and 240
    ),
    color text not null check (
        color in (
            '#b9dbe0', '#c5dbb4', '#f5dda0', '#f0b5a1',
            '#d0c4e3', '#a9c5df', '#f0c5d0', '#f1efe8'
        )
    ),
    created_at timestamptz not null default now(),
    constraint posts_kind_fields_check check (
        (
            kind = 'memory'
            and month_key is not null
            and month_key ~ '^(2026-(0[4-9]|1[0-2])|2027-0[1-3])$'
            and char_length(event) <= 120
        )
        or (
            kind = 'letter'
            and month_key is null
            and event = ''
        )
    )
);

create index if not exists posts_created_at_idx
    on public.posts (created_at);

alter table public.posts enable row level security;

drop policy if exists "Anyone can read class posts" on public.posts;
create policy "Anyone can read class posts"
    on public.posts
    for select
    to anon, authenticated
    using (true);

revoke all on public.posts from anon, authenticated;
grant select on public.posts to anon, authenticated;
grant select, insert, update, delete on public.posts to service_role;

create table if not exists public.post_reports (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null references public.posts (id) on delete cascade,
    created_at timestamptz not null default now()
);

create index if not exists post_reports_created_at_idx
    on public.post_reports (created_at);

alter table public.post_reports enable row level security;
revoke all on public.post_reports from anon, authenticated;
grant select, insert, delete on public.post_reports to service_role;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.post_rate_limits (
    fingerprint text primary key check (fingerprint ~ '^[0-9a-f]{64}$'),
    window_started_at timestamptz not null,
    attempts integer not null check (attempts > 0)
);

alter table private.post_rate_limits enable row level security;
revoke all on private.post_rate_limits from public, anon, authenticated, service_role;

create or replace function public.consume_post_limit(p_fingerprint text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    current_attempts integer;
begin
    if p_fingerprint !~ '^[0-9a-f]{64}$' then
        return false;
    end if;

    delete from private.post_rate_limits
    where window_started_at < now() - interval '24 hours';

    insert into private.post_rate_limits as rate_limits (
        fingerprint,
        window_started_at,
        attempts
    )
    values (p_fingerprint, now(), 1)
    on conflict (fingerprint) do update
    set
        window_started_at = case
            when rate_limits.window_started_at <= now() - interval '10 minutes'
                then excluded.window_started_at
            else rate_limits.window_started_at
        end,
        attempts = case
            when rate_limits.window_started_at <= now() - interval '10 minutes'
                then 1
            else rate_limits.attempts + 1
        end
    returning attempts into current_attempts;

    return current_attempts <= 20;
end;
$$;

revoke all on function public.consume_post_limit(text) from public, anon, authenticated;
grant execute on function public.consume_post_limit(text) to service_role;

do $$
begin
    if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'posts'
    ) then
        alter publication supabase_realtime add table public.posts;
    end if;
end;
$$;
