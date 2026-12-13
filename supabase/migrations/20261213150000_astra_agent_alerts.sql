-- Atomically commit a background check and the private inbox alerts it produced.
create or replace function public.commit_astra_paper_check(
  account_id uuid, agent_source text, expected_at timestamptz, portfolio jsonb, alerts jsonb
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  update public.source_state
  set payload = portfolio, updated_at = greatest(clock_timestamp(), expected_at + interval '1 millisecond')
  where user_id = account_id and source_id = agent_source and updated_at = expected_at;
  if not found then return false; end if;

  insert into public.pf_messages (user_id, key, kind, title, body, href, cta)
  select account_id::text, alert.key, 'alert', alert.title, alert.body, '/astra-trading?view=paper', 'Open paper agents'
  from jsonb_to_recordset(alerts) as alert(key text, title text, body text)
  on conflict do nothing;

  return true;
end
$$;

revoke all on function public.commit_astra_paper_check(uuid, text, timestamptz, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.commit_astra_paper_check(uuid, text, timestamptz, jsonb, jsonb) to service_role;
