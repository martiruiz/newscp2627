-- My Club: a club's own accounts (clubs.accounts, the "Club account" tab) can also be club-only, per club
-- (clubs.own_club_only, off by default: the other clubs don't change). When it's on, every post of those accounts only shows
-- in that club's My Club (content_ideas.club_only), the ones already in the library too, except an account whose handle is
-- in the public scraping list (Admin → Scraped profiles) on any network: its posts stay public, as with players and sponsors.
--   · club_post_ok: the club's members can read the club-only posts of its own accounts (before: only people's accounts)
--   · club_mark_posts: also marks them (Admin → Import and Admin → My Club run it after every import)
-- First club: Atlético de Madrid (id 5). Run after my-club-access.sql and my-club-daily.sql. Safe to run again.

alter table public.clubs add column if not exists own_club_only boolean not null default false;

create or replace function public.club_post_ok(p_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.content_ideas ci
    join public.club_person_accounts a on a.platform = ci.account_platform and a.handle = ci.account
    join public.club_people p on p.id = a.person_id
    where ci.id = p_id and public.club_can_view(p.club_id)) or exists (
    select 1 from public.content_ideas ci
    join public.clubs c on c.own_club_only
    cross join lateral jsonb_array_elements(c.accounts) x
    where ci.id = p_id and x ->> 'platform' = ci.account_platform and lower(x ->> 'handle') = lower(ci.account)
      and public.club_can_view(c.id));
$$;
revoke execute on function public.club_post_ok(bigint) from public, anon;
grant execute on function public.club_post_ok(bigint) to authenticated;

-- the posts of the own accounts of the clubs with own_club_only (not in the public scraping list) → club-only
create or replace function public.club_mark_own_posts(p_ids bigint[] default null)
returns int language plpgsql volatile security definer set search_path = public as $$
declare v int;
begin
  update public.content_ideas ci set club_only = true
  from public.clubs c cross join lateral jsonb_array_elements(c.accounts) x
  where c.own_club_only and not ci.club_only
    and x ->> 'platform' = ci.account_platform and lower(x ->> 'handle') = lower(ci.account)
    and (p_ids is null or ci.id = any (p_ids))
    -- public: in the public scraping list on any network (atleticodemadrid is public on Instagram, so its TikTok stays public too)
    and not exists (select 1 from public.scraped_profiles sp where sp.active and lower(sp.handle) = lower(ci.account));
  get diagnostics v = row_count;
  return v;
end $$;
revoke execute on function public.club_mark_own_posts(bigint[]) from public, anon, authenticated;

create or replace function public.club_mark_posts(p_ids bigint[] default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_marked int := 0; v_tagged int := 0;
begin
  if not public.is_admin() then raise exception 'Not allowed'; end if;
  create temporary table _cp on commit drop as
    select distinct on (ci.id) ci.id as idea_id, p.club_id, p.kind,
      (select s.name from public.club_links l left join public.club_teams t on t.id = l.team_id
         join public.club_sections s on s.id = coalesce(l.section_id, t.section_id) where l.person_id = p.id order by l.active desc limit 1) as section,
      ci.created_at >= a.created_at and not exists (select 1 from public.scraped_profiles sp where sp.active and sp.platform = a.platform and sp.handle = a.handle) as private
    from public.club_person_accounts a
    join public.club_people p on p.id = a.person_id
    join public.content_ideas ci on ci.account_platform = a.platform and ci.account = a.handle
    where p_ids is null or ci.id = any (p_ids)
    order by ci.id, p.kind;   -- a post of a player and a sponsor at once: player first
  update public.content_ideas c set club_only = true from _cp where c.id = _cp.idea_id and _cp.private and not c.club_only;
  get diagnostics v_marked = row_count;
  v_marked := v_marked + public.club_mark_own_posts(p_ids);   -- the clubs' own accounts (own_club_only)
  -- the tags they miss, only on the club-only posts (public posts are never touched) and one value per category, only when
  -- the post has none in it. Players: club + sport of their section + Player. Sponsors: only Brand (a brand's post isn't
  -- necessarily about the club).
  with want as (
    select _cp.idea_id, ic.id as value_id, ic.category from _cp
    join public.clubs cl on cl.id = _cp.club_id
    join public.idea_catalog ic on (_cp.kind = 'player' and ic.category = 'club' and lower(ic.name) = lower(cl.name))
      or (_cp.kind = 'player' and ic.category = 'sport' and _cp.section is not null and lower(ic.name) = lower(public.club_sport_name(_cp.section)))
      or (ic.category = 'entity' and ic.name = case _cp.kind when 'player' then 'Player' when 'sponsor' then 'Brand' when 'creator' then 'Content Creators' end)
    where _cp.private
  )
  insert into public.content_idea_tags (idea_id, value_id)
    select w.idea_id, w.value_id from want w
    where not exists (select 1 from public.content_idea_tags t join public.idea_catalog x on x.id = t.value_id where t.idea_id = w.idea_id and x.category = w.category)
  on conflict do nothing;
  get diagnostics v_tagged = row_count;
  return jsonb_build_object('posts', (select count(*) from _cp), 'club_only', v_marked, 'tags_added', v_tagged);
end $$;
revoke execute on function public.club_mark_posts(bigint[]) from public, anon;
grant execute on function public.club_mark_posts(bigint[]) to authenticated;

-- Atlético de Madrid: its own accounts only in its My Club, the posts already in the library too
update public.clubs set own_club_only = true where id = 5;
select public.club_mark_own_posts(null) as marked;
