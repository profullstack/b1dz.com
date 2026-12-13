create table if not exists public.astra_broker_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  broker text not null check (broker in ('kraken', 'alpaca')),
  mode text not null check (mode in ('paper', 'live') and (mode <> 'paper' or broker = 'alpaca')),
  order_usd integer not null check (order_usd between 10 and 100000 and (broker <> 'kraken' or order_usd <= 100)),
  exposure_usd integer not null check (exposure_usd between order_usd and 100000),
  daily_usd integer not null check (daily_usd between order_usd and 100000),
  price_bps integer not null check (price_bps between 1 and 100),
  enabled boolean not null default false,
  linked_account text,
  updated_at timestamptz not null default now()
);

create table if not exists public.astra_broker_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null check (broker in ('kraken', 'alpaca')),
  mode text not null check (mode in ('paper', 'live')),
  symbol text not null check (symbol in ('BTC-USD', 'ETH-USD')),
  side text not null check (side in ('buy', 'sell')),
  signal_day date not null,
  quantity numeric not null check (quantity > 0),
  limit_usd numeric not null check (limit_usd > 0),
  reserved_usd numeric not null check (reserved_usd >= quantity * limit_usd),
  status text not null default 'pending' check (status in ('pending', 'filled', 'unfilled')),
  broker_order_id text,
  executed_qty numeric,
  executed_usd numeric,
  broker_fee_usd numeric,
  profit_usd numeric,
  fee_preview_usd numeric,
  created_at timestamptz not null default now(),
  unique (user_id, broker, mode, symbol, signal_day)
);
create index if not exists astra_broker_pending on public.astra_broker_orders(user_id) where status = 'pending';

create table if not exists public.astra_broker_positions (
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null,
  mode text not null,
  symbol text not null,
  quantity numeric not null check (quantity >= 0),
  basis_usd numeric not null check (basis_usd >= 0),
  primary key (user_id, broker, mode, symbol)
);

alter table public.astra_broker_profiles enable row level security;
alter table public.astra_broker_orders enable row level security;
alter table public.astra_broker_positions enable row level security;
revoke all on public.astra_broker_profiles, public.astra_broker_orders, public.astra_broker_positions from public, anon, authenticated;
grant select, insert, update, delete on public.astra_broker_profiles, public.astra_broker_orders, public.astra_broker_positions to service_role;

create or replace function public.reserve_astra_order(
  account_id uuid, profile_at timestamptz, account_key text, asset text, direction text, candle date,
  units numeric, limit_price numeric, risk_usd numeric
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  profile public.astra_broker_profiles;
  reserved uuid;
begin
  select * into profile from public.astra_broker_profiles where user_id = account_id for update;
  if not found or not profile.enabled or profile.updated_at <> profile_at or
    (profile.linked_account is not null and profile.linked_account <> account_key) then return null; end if;
  if candle <> (now() at time zone 'UTC')::date - 1 or
    now() > date_trunc('day', now(), 'UTC') + interval '30 minutes' or risk_usd > profile.order_usd
    or risk_usd + coalesce((
      select sum(o.reserved_usd) from public.astra_broker_orders o
      where o.user_id = account_id and o.broker = profile.broker and o.mode = profile.mode and o.signal_day = candle
    ), 0) > profile.daily_usd
    or exists (select 1 from public.astra_broker_orders o where o.user_id = account_id and o.status = 'pending')
    then return null; end if;
  if not exists (
    select 1 from public.user_installed_plugins
    where user_id = account_id and plugin_id = 'astra-trading' and status = 'active' and paid_until > now()
  ) and not exists (select 1 from public.astra_newsletter_access(array[account_id])) then return null; end if;

  insert into public.astra_broker_orders(user_id, broker, mode, symbol, side, signal_day, quantity, limit_usd, reserved_usd)
  values (account_id, profile.broker, profile.mode, asset, direction, candle, units, limit_price, risk_usd)
  on conflict (user_id, broker, mode, symbol, signal_day) do nothing returning id into reserved;
  if reserved is not null and profile.linked_account is null then
    update public.astra_broker_profiles set linked_account = account_key where user_id = account_id;
  end if;
  return reserved;
end
$$;

create or replace function public.settle_astra_order(
  order_id uuid, broker_id text, filled_units numeric, filled_usd numeric, venue_fee_usd numeric
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  ord public.astra_broker_orders;
  pos public.astra_broker_positions;
  released_basis numeric;
  profit numeric;
begin
  select * into ord from public.astra_broker_orders where id = order_id and status = 'pending' for update;
  if not found then return false; end if;
  if ord.broker_order_id is not null and ord.broker_order_id <> broker_id then return false; end if;
  if filled_units < 0 or filled_units > ord.quantity or filled_usd < 0 or filled_usd > 100000000 or
    venue_fee_usd < 0 or venue_fee_usd > filled_usd or
    (filled_units > 0 and filled_usd <= 0) or (filled_units = 0 and (filled_usd <> 0 or venue_fee_usd <> 0)) then
    raise exception 'Invalid broker fill';
  end if;
  if filled_units > 0 and ord.side = 'buy' then
    insert into public.astra_broker_positions values (ord.user_id, ord.broker, ord.mode, ord.symbol, filled_units, filled_usd + venue_fee_usd)
    on conflict (user_id, broker, mode, symbol) do update
    set quantity = public.astra_broker_positions.quantity + excluded.quantity, basis_usd = public.astra_broker_positions.basis_usd + excluded.basis_usd;
  elsif filled_units > 0 then
    select * into pos from public.astra_broker_positions
    where user_id = ord.user_id and broker = ord.broker and mode = ord.mode and symbol = ord.symbol for update;
    if not found or pos.quantity < filled_units then raise exception 'Fill exceeds agent position'; end if;
    released_basis = pos.basis_usd * filled_units / pos.quantity;
    profit = filled_usd - venue_fee_usd - released_basis;
    update public.astra_broker_positions set quantity = pos.quantity - filled_units, basis_usd = pos.basis_usd - released_basis
    where user_id = ord.user_id and broker = ord.broker and mode = ord.mode and symbol = ord.symbol;
  end if;

  update public.astra_broker_orders
  set status = case when filled_units > 0 then 'filled' else 'unfilled' end, broker_order_id = broker_id,
    executed_qty = filled_units, executed_usd = filled_usd, broker_fee_usd = venue_fee_usd, profit_usd = profit,
    fee_preview_usd = case when ord.mode = 'live' and profit is not null then round(greatest(profit, 0) * 0.015, 2) end
  where id = order_id;

  insert into public.pf_messages (user_id, key, kind, title, body, href, cta)
  values (ord.user_id::text, 'astra-broker:' || ord.id::text, 'alert',
    case when ord.mode = 'live' then 'Astra live' else 'Astra broker paper' end || ' order ' ||
      case when filled_units = 0 then 'closed without a fill' else 'filled' end,
    initcap(ord.side) || ' ' || ord.symbol || ' via ' || initcap(ord.broker) ||
      case when filled_units > 0 then ' for $' || round(filled_usd, 2)::text else '' end || '.',
    '/astra-trading?view=paper#broker-automation', 'View broker activity') on conflict do nothing;
  return true;
end
$$;

revoke all on function public.reserve_astra_order(uuid, timestamptz, text, text, text, date, numeric, numeric, numeric),
  public.settle_astra_order(uuid, text, numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_astra_order(uuid, timestamptz, text, text, text, date, numeric, numeric, numeric),
  public.settle_astra_order(uuid, text, numeric, numeric, numeric) to service_role;

create or replace function public.save_astra_broker_settings(
  account_id uuid, venue text, execution text, order_cap integer, exposure_cap integer, daily_cap integer, price_cap integer, active boolean
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  profile public.astra_broker_profiles;
begin
  select * into profile from public.astra_broker_profiles where user_id = account_id for update;
  if found and (profile.broker <> venue or profile.mode <> execution) and (
    exists (select 1 from public.astra_broker_orders where user_id = account_id and status = 'pending') or
    exists (select 1 from public.astra_broker_positions where user_id = account_id and quantity > 0)
  ) then return false; end if;

  insert into public.astra_broker_profiles (user_id, broker, mode, order_usd, exposure_usd, daily_usd, price_bps, enabled)
  values (account_id, venue, execution, order_cap, exposure_cap, daily_cap, price_cap, active)
  on conflict (user_id) do update set broker = excluded.broker, mode = excluded.mode, order_usd = excluded.order_usd,
    exposure_usd = excluded.exposure_usd, daily_usd = excluded.daily_usd, price_bps = excluded.price_bps, enabled = excluded.enabled,
    linked_account = case when profile.broker = excluded.broker and profile.mode = excluded.mode then profile.linked_account end,
    updated_at = now();
  return true;
end
$$;

revoke all on function public.save_astra_broker_settings(uuid, text, text, integer, integer, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.save_astra_broker_settings(uuid, text, text, integer, integer, integer, integer, boolean) to service_role;

create or replace function public.claim_astra_alert_deliveries(media text[])
returns table (account_id uuid, medium text, destination text, day date, event_id uuid, title text, body text)
language sql security invoker set search_path = '' as $$
  with candidates as (
    select c.user_id, c.channel, c.address, (now() at time zone c.timezone)::date as local_day,
      message.id as message_id, message.title, message.body
    from public.astra_contacts c
    join lateral (
      select m.id, m.title, m.body from public.pf_messages m
      where m.user_id = c.user_id::text and (m.key like 'astra-paper:%' or m.key like 'astra-broker:%')
        and m.created_at >= greatest(c.notify_since, now() - interval '24 hours')
        and not exists (select 1 from public.astra_alert_deliveries seen where seen.user_id = c.user_id and seen.message_id = m.id)
      order by (m.key like 'astra-broker:%') desc, m.created_at desc, m.id desc limit 1
    ) message on true
    where c.notify_since is not null and c.channel = any(media)
      and extract(hour from now() at time zone c.timezone) between 8 and 19
      and not exists (
        select 1 from public.astra_alert_deliveries sent
        where sent.user_id = c.user_id and sent.claimed_at > now() - interval '23 hours'
      )
    order by c.user_id limit 50
  ), claimed as (
    insert into public.astra_alert_deliveries (user_id, channel, local_day, message_id)
    select user_id, channel, local_day, message_id from candidates
    on conflict do nothing returning *
  )
  select c.user_id, c.channel, c.address, c.local_day, c.message_id, c.title, c.body
  from candidates c join claimed using(user_id, local_day, message_id)
$$;

