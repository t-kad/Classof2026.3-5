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

alter table public.posts
    add column if not exists timeline_date date,
    add column if not exists image_path text;

update public.posts
set timeline_date = case
    when month_key = '2027-03' then date '2027-03-05'
    else make_date(split_part(month_key, '-', 1)::integer, split_part(month_key, '-', 2)::integer, 15)
end
where kind = 'memory'
  and timeline_date is null;

do $$
begin
    if not exists (
        select 1
        from pg_constraint
        where conrelid = 'public.posts'::regclass
          and conname = 'posts_timeline_image_check'
    ) then
        alter table public.posts
            add constraint posts_timeline_image_check check (
                (
                    kind = 'memory'
                    and (
                        timeline_date is null
                        or (
                            timeline_date between date '2026-04-06' and date '2027-03-05'
                            and month_key = to_char(timeline_date, 'YYYY-MM')
                        )
                    )
                    and (image_path is null or image_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$')
                )
                or (
                    kind = 'letter'
                    and timeline_date is null
                    and image_path is null
                )
            );
    end if;
end;
$$;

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

create table if not exists public.post_owners (
    post_id uuid primary key references public.posts (id) on delete cascade,
    token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$')
);

alter table public.post_owners enable row level security;
revoke all on public.post_owners from public, anon, authenticated;
grant select, insert, delete on public.post_owners to service_role;

create index if not exists post_reports_created_at_idx
    on public.post_reports (created_at);

alter table public.post_reports enable row level security;
revoke all on public.post_reports from anon, authenticated;
grant select, insert, delete on public.post_reports to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'memory-photos',
    'memory-photos',
    true,
    5242880,
    array['image/webp']::text[]
)
on conflict (id) do update
set
    public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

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

    return current_attempts <= 100;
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
