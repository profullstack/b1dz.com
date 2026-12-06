-- The b1dz inbox (@profullstack/messages, apps/web/src/lib/inbox.ts). Copied from the package schema.sql. Safe to run twice.
-- user_id is text so it fits any auth system's id; null means a broadcast.

create table if not exists public.pf_messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     text,
  key         text,
  kind        text not null default 'info' check (kind in ('info', 'promo', 'billing', 'alert')),
  title       text not null,
  body        text not null default '',
  href        text,
  cta         text,
  created_at  timestamptz not null default now(),
  starts_at   timestamptz,
  expires_at  timestamptz
);
-- One message per key per recipient; a broadcast (null user) counts as one recipient.
create unique index if not exists pf_messages_key_once on public.pf_messages (coalesce(user_id, ''), key) where key is not null;
create index if not exists pf_messages_user_created on public.pf_messages (user_id, created_at desc);

create table if not exists public.pf_message_receipts (
  message_id    uuid not null references public.pf_messages(id) on delete cascade,
  user_id       text not null,
  read_at       timestamptz,
  dismissed_at  timestamptz,
  primary key (message_id, user_id)
);
create index if not exists pf_message_receipts_user on public.pf_message_receipts (user_id);

-- Server only: no policies, so anon and signed-in clients read nothing directly.
alter table public.pf_messages enable row level security;
alter table public.pf_message_receipts enable row level security;
revoke all on public.pf_messages from anon, authenticated;
revoke all on public.pf_message_receipts from anon, authenticated;
grant select, insert, update, delete on public.pf_messages to service_role;
grant select, insert, update, delete on public.pf_message_receipts to service_role;
