-- Automatic import: after each scraping run the PC sends its CSV files to the Edge Function "import-cron", which calls these.
-- One call = one transaction: the posts already in the library are left as they are, the new ones go in with their account,
-- cover link, extras and My Club mark together (a club's private post is never public, not even for a moment).
-- Run after instagram-paid-partnership.sql and my-club-daily.sql. Safe to run again.

-- My Club's marking, also from the server (the rest of each function stays as it is)
do $do$
declare f record; v_src text;
begin
  for f in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('club_mark_posts', 'club_mark_own_posts') loop
    v_src := pg_get_functiondef(f.oid);
    if v_src like '%if not public.is_admin() then%' then
      execute replace(v_src, 'if not public.is_admin() then', 'if not (public.is_admin() or auth.role() = ''service_role'') then');
    end if;
  end loop;
end $do$;

create or replace function public.auto_import_rows(p_import_id bigint, p_rows jsonb)
returns jsonb language plpgsql volatile set search_path = public as $$
declare v_new jsonb; v_res jsonb; v_skipped int; v_done int;
begin
  if not exists (select 1 from public.idea_imports where id = p_import_id and status = 'importing' and created_by is null) then
    raise exception 'Import % is not open', p_import_id using errcode = '55000';
  end if;
  -- already in the library: left alone (the ones of this same import: a call repeated after a lost answer)
  select coalesce(jsonb_agg(r) filter (where c.id is null), '[]'),
         count(*) filter (where c.import_id is distinct from p_import_id and c.id is not null),
         count(*) filter (where c.import_id = p_import_id)
    into v_new, v_skipped, v_done
    from jsonb_array_elements(p_rows) r left join public.content_ideas c on c.external_id = trim(r ->> 'external_id');
  v_res := public.import_content_ideas_batch(p_import_id, v_new);
  perform public.set_idea_accounts(v_new);
  perform public.set_idea_cover_sources(v_new);
  perform public.set_idea_scrape_extras(v_new);
  perform public.club_mark_imported(array(select trim(r ->> 'external_id') from jsonb_array_elements(p_rows) r));
  return jsonb_build_object('created', (v_res ->> 'created')::int, 'existing', v_skipped, 'done', v_done,
    'errors', v_res -> 'errors', 'new_values', v_res -> 'new_values_created');
end $$;
revoke execute on function public.auto_import_rows(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.auto_import_rows(bigint, jsonb) to service_role;

-- the posts left without a cover, counted on the automatic imports of the last days (each new import recounts them)
create or replace function public.auto_import_cover_issues()
returns void language sql volatile set search_path = public as $$
  update public.idea_imports i set cover_issues = (select count(*) from public.content_ideas c
      where c.import_id = i.id and c.cover_url is null and c.cover_issue_ok_at is null)
    where i.created_by is null and i.status = 'completed'
      and i.completed_at between now() - interval '3 days' and now() - interval '3 hours';
$$;
revoke execute on function public.auto_import_cover_issues() from public, anon, authenticated;
grant execute on function public.auto_import_cover_issues() to service_role;
