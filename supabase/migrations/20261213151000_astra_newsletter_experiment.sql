create table if not exists public.astra_offers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  variant text not null check (variant in ('monthly', 'newsletter')),
  exposed_at timestamptz not null default now(),
  activated_at timestamptz,
  claimed_at timestamptz,
  subscriber_hash text unique
);

-- The newsletter sync publishes only hashes of confirmed, unsuppressed addresses.
create table if not exists public.astra_newsletter_snapshot (
  id boolean primary key default true check (id),
  synced_at timestamptz not null,
  member_hashes jsonb not null check (jsonb_typeof(member_hashes) = 'object')
);

alter table public.astra_offers enable row level security;
alter table public.astra_newsletter_snapshot enable row level security;
revoke all on public.astra_offers, public.astra_newsletter_snapshot from public, anon, authenticated;
grant select, insert, update, delete on public.astra_offers, public.astra_newsletter_snapshot to service_role;

create or replace function public.astra_newsletter_access(account_ids uuid[])
returns table (user_id uuid, paid_until timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select offer.user_id, snapshot.synced_at + interval '24 hours'
  from public.astra_offers offer
  join public.astra_newsletter_snapshot snapshot on snapshot.id
  join public.user_installed_plugins install on install.user_id = offer.user_id and install.plugin_id = 'astra-trading'
  where offer.user_id = any(account_ids) and offer.variant = 'newsletter' and install.status = 'active'
    and snapshot.synced_at > now() - interval '24 hours' and snapshot.member_hashes ? offer.subscriber_hash
$$;

revoke all on function public.astra_newsletter_access(uuid[]) from public, anon, authenticated;
grant execute on function public.astra_newsletter_access(uuid[]) to service_role;

create or replace view public.astra_offer_results as
select offer.variant, count(*) as offers_seen,
  count(install.user_id) as trials_started,
  count(offer.activated_at) as agents_enabled,
  count(offer.claimed_at) as newsletter_waivers_claimed,
  count(*) filter (where exists (
    select 1 from public.plugin_invoices invoice
    where invoice.user_id = offer.user_id and invoice.plugin_id = 'astra-trading' and invoice.paid_at is not null
  )) as paying_accounts
from public.astra_offers offer
left join public.user_installed_plugins install on install.user_id = offer.user_id and install.plugin_id = 'astra-trading'
group by offer.variant;
revoke all on public.astra_offer_results from public, anon, authenticated;
grant select on public.astra_offer_results to service_role;
