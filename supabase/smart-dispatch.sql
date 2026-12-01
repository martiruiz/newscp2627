-- Smart filters every 4 hours (00, 04, 08, 12, 16 and 20 h): GitHub drops most of the Action's scheduled runs (2-3 a day
-- instead of 8), so the server does the work itself with the Edge Function "smart-cron". pg_cron "scp-smart" looks every
-- minute, one call at a time:
--   · in a new 4-hour slot, the posts ready (with their cover, never sent before) are sent, 100 per call, until none is left
--   · the batches sent are looked at every 5 minutes until they are collected, so the filters don't wait for the next slot
-- First deploy the function: npx supabase functions deploy smart-cron --no-verify-jwt. Run once, after smart-health.sql. Safe to run again.
alter table public.smart_status add column if not exists dispatched_at timestamptz;   -- the lock of the call under way
alter table public.smart_status add column if not exists checked_at timestamptz;      -- when the batches were last looked at
alter table public.smart_status add column if not exists sent_slot timestamptz;       -- the last 4-hour slot whose posts are all sent
drop function if exists public.smart_dispatch_reason();

-- the next posts to send, newest first (imported in the last 7 days; without a cover they wait for it 24 hours)
create or replace function public.smart_ready(p_limit int default 100)
returns bigint[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(id), '{}') from (
    select c.id from public.content_ideas c
    where c.id > (select max(id) - 60000 from public.content_ideas)   -- the recent ones, on the index of pending posts
      and c.created_at > now() - interval '7 days' and c.smart_at is null and c.unavailable_at is null
      and (c.cover_url is not null or c.created_at < now() - interval '24 hours')
      and c.id not in (select unnest(post_ids) from public.smart_batches where created_at > now() - interval '8 days')
    order by c.id desc limit p_limit) x;
$$;
revoke execute on function public.smart_ready(int) from public, anon, authenticated;
grant execute on function public.smart_ready(int) to service_role;

create or replace function public.smart_dispatch()
returns text language plpgsql security definer set search_path = public as $$
declare
  s public.smart_status;
  v_slot timestamptz := date_bin('4 hours', now(), '2026-01-01 00:00:00+01');
  v_step text;
begin
  select * into s from public.smart_status where id = 1;
  if s.dispatched_at > now() - interval '5 minutes' then return null; end if;
  if s.sent_slot is distinct from v_slot and cardinality(public.smart_ready(1)) > 0 then
    v_step := 'send';
  elsif s.sent_slot is distinct from v_slot or (coalesce(s.checked_at, '-infinity') < now() - interval '5 minutes' and exists (
    select 1 from public.smart_batches where collected_at is null and kind = 'all'
      and created_at between now() - interval '2 days' and now() - interval '5 minutes')) then
    v_step := 'collect';
  else return null;
  end if;
  update public.smart_status set dispatched_at = now(), sent_slot = case when v_step = 'collect' then v_slot else sent_slot end where id = 1;
  perform net.http_post(
    url := 'https://wppdbomtiliutpxsimtp.supabase.co/functions/v1/smart-cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', 'sb_publishable_oq57pA0ZaavEQPDBYeWH-w_TRybCb05',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := jsonb_build_object('step', v_step), timeout_milliseconds := 140000);
  return v_step;
end $$;
revoke execute on function public.smart_dispatch() from public, anon, authenticated;

select cron.unschedule('scp-smart') where exists (select 1 from cron.job where jobname = 'scp-smart');
select cron.schedule('scp-smart', '* * * * *', 'select public.smart_dispatch()');

-- the library's counts with the new labels (about a minute: too long for the function), 40 minutes after each slot (UTC)
select cron.unschedule('scp-smart-stats') where exists (select 1 from cron.job where jobname = 'scp-smart-stats');
select cron.schedule('scp-smart-stats', '40 3-23/4 * * *', $$select public.refresh_library_stats('all')$$);
