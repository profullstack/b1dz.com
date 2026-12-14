-- Opt-in to independent Astra access. Only the worker and trusted settings
-- handlers can read or write this table. The account vault stays separate.
create table if not exists public.astra_kraken_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  request_id uuid not null default gen_random_uuid(),
  cipher jsonb,
  requested_at timestamptz not null default now(),
  saved_at timestamptz
);

alter table public.astra_kraken_access enable row level security;
revoke all on public.astra_kraken_access from public, anon, authenticated;
grant select, insert, update, delete on public.astra_kraken_access to service_role;
