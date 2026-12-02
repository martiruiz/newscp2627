-- Posts flagged as unavailable (gone_at, supabase/gone-not-hidden.sql) are looked at again every night and deleted when
-- they're really gone: the covers function, { gone: true }, from pg_cron "scp-gone" (every 10 min, 1:00–4:59 UTC).
--   · Only posts flagged more than 3 days ago, with no cover, not kept by hand (Keep → gone_ok_at; an import issue kept →
--     cover_issue_ok_at). Each post at most once every 20 h.
--   · Never Instagram (its embed answers the same for a deleted post and for an account with embedding switched off) nor
--     LinkedIn: those stay in Admin → Content ideas → "to review".
--   · The platform says "not there" (TikTok/X "removed", Facebook "no longer available", YouTube 404) on two different
--     nights → deleted, with everything that hangs from it (cascade). Its id, link and title stay in gone_deleted.
--   · It's there again → unflagged, with its cover. Unsure (no answer, private, blocked) → left as it is.
-- Run once in Supabase (SQL Editor). Safe to run again.
alter table public.content_ideas add column if not exists gone_ok_at timestamptz;          -- kept by hand: never deleted
alter table public.content_ideas add column if not exists gone_checked_at timestamptz;     -- last night recheck
alter table public.content_ideas add column if not exists gone_misses smallint not null default 0;   -- "not there" answers in a row

create table if not exists public.gone_deleted (
  id bigint primary key, url text, title text, deleted_at timestamptz not null default now());
alter table public.gone_deleted enable row level security;
drop policy if exists "Admins read gone_deleted" on public.gone_deleted;
create policy "Admins read gone_deleted" on public.gone_deleted for select to authenticated using (public.is_admin());

-- the posts that are due, oldest flag first; claimed (gone_checked_at) so no two runs take the same post
create or replace function public.claim_gone_checks(p_n int default 10)
returns table (id bigint, url text, title text, gone_misses smallint) language sql volatile security definer set search_path = public as $$
  update public.content_ideas c set gone_checked_at = now()
  where c.id in (select x.id from public.content_ideas x
      where x.gone_at < now() - interval '3 days' and x.cover_url is null and x.gone_ok_at is null and x.cover_issue_ok_at is null
        and coalesce(x.url, '') !~* '(instagram|linkedin)\.com'
        and (x.gone_checked_at is null or x.gone_checked_at < now() - interval '20 hours')
      order by x.gone_at limit greatest(p_n, 0) for update skip locked)
  returning c.id, c.url, c.title, c.gone_misses;
$$;
-- the same posts without claiming them (the dry run)
create or replace function public.gone_candidates(p_n int default 20, p_offset int default 0)
returns table (id bigint, url text, title text, gone_misses smallint) language sql stable security definer set search_path = public as $$
  select x.id, x.url, x.title, x.gone_misses from public.content_ideas x
  where x.gone_at < now() - interval '3 days' and x.cover_url is null and x.gone_ok_at is null and x.cover_issue_ok_at is null
    and coalesce(x.url, '') !~* '(instagram|linkedin)\.com'
  order by x.gone_at, x.id limit greatest(p_n, 0) offset greatest(p_offset, 0);
$$;
revoke all on function public.claim_gone_checks(int) from public, anon, authenticated;
revoke all on function public.gone_candidates(int, int) from public, anon, authenticated;
grant execute on function public.claim_gone_checks(int) to service_role;
grant execute on function public.gone_candidates(int, int) to service_role;

-- a post that leaves the flag starts again from zero
create or replace function public.content_ideas_gone_reset() returns trigger language plpgsql as $$
begin
  if new.gone_at is null and old.gone_at is not null then new.gone_misses := 0; end if;
  return new;
end $$;
drop trigger if exists content_ideas_gone_reset on public.content_ideas;
create trigger content_ideas_gone_reset before update of gone_at on public.content_ideas
  for each row execute function public.content_ideas_gone_reset();

-- every 10 minutes at night (1:00–4:59 UTC), only while there's something due
select cron.unschedule('scp-gone') where exists (select 1 from cron.job where jobname = 'scp-gone');
select cron.schedule('scp-gone', '*/10 1-4 * * *', $cron$
  select net.http_post(
    url := 'https://wppdbomtiliutpxsimtp.supabase.co/functions/v1/covers',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', 'sb_publishable_oq57pA0ZaavEQPDBYeWH-w_TRybCb05',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := '{"gone": true}'::jsonb, timeout_milliseconds := 70000)
  where exists (select 1 from public.content_ideas where gone_at < now() - interval '3 days' and cover_url is null and gone_ok_at is null
                  and cover_issue_ok_at is null and coalesce(url, '') !~* '(instagram|linkedin)\.com'
                  and (gone_checked_at is null or gone_checked_at < now() - interval '20 hours'))
$cron$);
