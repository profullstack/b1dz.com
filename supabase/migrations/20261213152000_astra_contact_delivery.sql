create table if not exists public.astra_contacts (
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  address text not null,
  verified_at timestamptz not null default now(),
  notify_since timestamptz,
  timezone text not null default 'UTC',
  primary key (user_id, channel)
);
create unique index if not exists astra_contacts_one_external_channel on public.astra_contacts(user_id) where notify_since is not null;

create table if not exists public.astra_contact_challenges (
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  address text not null,
  code_hash text not null,
  requested_at timestamptz not null,
  attempts integer not null default 0,
  primary key (user_id, channel)
);
create table if not exists public.astra_contact_requests (
  address text not null,
  hour timestamptz not null,
  requests integer not null,
  primary key (address, hour)
);
alter table public.astra_contact_requests enable row level security;
revoke all on public.astra_contact_requests from public, anon, authenticated;
grant select, insert, update, delete on public.astra_contact_requests to service_role;

create table if not exists public.astra_alert_deliveries (
  user_id uuid not null references auth.users(id) on delete cascade,
  channel text not null check (channel in ('email', 'sms')),
  local_day date not null,
  message_id uuid not null references public.pf_messages(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (user_id, local_day)
);

alter table public.astra_contacts enable row level security;
alter table public.astra_contact_challenges enable row level security;
alter table public.astra_alert_deliveries enable row level security;
revoke all on public.astra_contacts, public.astra_contact_challenges, public.astra_alert_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.astra_contacts, public.astra_contact_challenges, public.astra_alert_deliveries to service_role;

create or replace function public.begin_astra_contact_check(account_id uuid, medium text, destination text, digest text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(destination, 1));
  if (select coalesce(sum(requests), 0) from public.astra_contact_requests
    where address = destination and hour >= date_trunc('hour', now()) - interval '1 hour') >= 3 then
    return false;
  end if;
  insert into public.astra_contact_challenges (user_id, channel, address, code_hash, requested_at)
  values (account_id, medium, destination, digest, now())
  on conflict (user_id, channel) do update
  set address = excluded.address, code_hash = excluded.code_hash, requested_at = excluded.requested_at, attempts = 0
  where public.astra_contact_challenges.requested_at < now() - interval '5 minutes';
  if not found then return false; end if;
  insert into public.astra_contact_requests values (destination, date_trunc('hour', now()), 1)
  on conflict (address, hour) do update set requests = public.astra_contact_requests.requests + 1;
  delete from public.astra_contact_requests where hour < now() - interval '2 hours';
  return true;
end
$$;

create or replace function public.verify_astra_contact(account_id uuid, medium text, digest text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  challenge public.astra_contact_challenges;
  previous_address text;
begin
  perform pg_advisory_xact_lock(hashtextextended(account_id::text, 2));
  select * into challenge from public.astra_contact_challenges
  where user_id = account_id and channel = medium and requested_at > now() - interval '15 minutes'
    and attempts < 5 for update;
  if not found then return false; end if;
  update public.astra_contact_challenges set attempts = attempts + 1 where user_id = account_id and channel = medium;
  if challenge.code_hash <> digest then return false; end if;

  select address into previous_address from public.astra_contacts where user_id = account_id and channel = medium;
  insert into public.astra_contacts (user_id, channel, address)
  values (account_id, medium, challenge.address)
  on conflict (user_id, channel) do update set address = excluded.address, verified_at = now(),
    notify_since = case when public.astra_contacts.address = excluded.address then public.astra_contacts.notify_since end;

  if medium = 'email' and previous_address is distinct from challenge.address then
    update public.astra_offers set subscriber_hash = null where user_id = account_id;
  end if;

  update public.astra_contact_challenges set attempts = 5 where user_id = account_id and channel = medium;
  return true;
end
$$;

create or replace function public.set_astra_alert_channel(account_id uuid, medium text, zone text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(account_id::text, 2));
  if medium is not null and not exists (
    select 1 from public.astra_contacts where user_id = account_id and channel = medium
  ) then return false; end if;

  update public.astra_contacts set notify_since = null where user_id = account_id and channel is distinct from medium;
  update public.astra_contacts set notify_since = coalesce(notify_since, now()), timezone = zone
  where user_id = account_id and channel = medium;
  return true;
end
$$;

-- At most one external message per account and local day. Claim before sending
-- so a restarted sender cannot deliver the same message again.
create or replace function public.claim_astra_alert_deliveries(media text[])
returns table (account_id uuid, medium text, destination text, day date, event_id uuid, title text, body text)
language sql security invoker set search_path = '' as $$
  with candidates as (
    select c.user_id, c.channel, c.address, (now() at time zone c.timezone)::date as local_day,
      message.id as message_id, message.title, message.body
    from public.astra_contacts c
    join lateral (
      select m.id, m.title, m.body from public.pf_messages m
      where m.user_id = c.user_id::text and m.key like 'astra-paper:%'
        and m.created_at >= greatest(c.notify_since, now() - interval '24 hours')
        and not exists (select 1 from public.astra_alert_deliveries seen where seen.user_id = c.user_id and seen.message_id = m.id)
      order by m.created_at desc, m.id desc limit 1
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

create or replace function public.claim_astra_newsletter_waiver(account_id uuid, expected_address text, digest text)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  snapshot public.astra_newsletter_snapshot;
begin
  perform pg_advisory_xact_lock(hashtextextended(account_id::text, 2));
  if not exists (
    select 1 from public.astra_contacts where user_id = account_id and channel = 'email' and address = expected_address
  ) then return 'unavailable'; end if;
  select * into snapshot from public.astra_newsletter_snapshot where id and synced_at > now() - interval '30 minutes';
  if not found then return 'unavailable'; end if;
  if not snapshot.member_hashes ? digest then return 'unconfirmed'; end if;
  update public.astra_offers set subscriber_hash = digest, claimed_at = coalesce(claimed_at, now())
  where user_id = account_id and variant = 'newsletter';
  if not found then return 'unavailable'; end if;
  return 'active';
end
$$;

revoke all on function public.begin_astra_contact_check(uuid, text, text, text),
  public.verify_astra_contact(uuid, text, text), public.set_astra_alert_channel(uuid, text, text),
  public.claim_astra_alert_deliveries(text[]), public.claim_astra_newsletter_waiver(uuid, text, text) from public, anon, authenticated;
grant execute on function public.begin_astra_contact_check(uuid, text, text, text),
  public.verify_astra_contact(uuid, text, text), public.set_astra_alert_channel(uuid, text, text),
  public.claim_astra_alert_deliveries(text[]), public.claim_astra_newsletter_waiver(uuid, text, text) to service_role;
