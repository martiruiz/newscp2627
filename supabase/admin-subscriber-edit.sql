-- Admin → Memberships → Subscribers → subscriber card: edit the client's details and their manual access.
--   · admin_update_profile: first and last name (the e-mail is changed by the stripe-admin function, action update_email).
--   · admin_change_grant: another plan and/or end date for a plan granted by hand (no money moves). The old grant is
--     revoked and a new one is created with the same reason, so the history keeps both.
--     Stripe subscriptions are not changed here: their plan changes in Stripe.
--   · admin_log_signin_email: the card's "Send sign-in e-mail" button (Supabase sends it) leaves a line in the audit.
-- Run once in Supabase (SQL Editor), after memberships.sql. Safe to run again.

create or replace function public.admin_update_profile(p_user uuid, p_first text, p_last text)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.billing_require_admin();
  update public.profiles set first_name = nullif(trim(p_first), ''), last_name = nullif(trim(p_last), '') where id = p_user;
  if not found then raise exception 'No profile for this account'; end if;
  perform public.billing_audit('account.updated', p_user, null, jsonb_build_object('first_name', nullif(trim(p_first), ''), 'last_name', nullif(trim(p_last), '')));
end $$;

create or replace function public.admin_change_grant(p_grant uuid, p_plan text, p_ends timestamptz)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare g public.entitlement_grants; gid uuid;
begin
  perform public.billing_require_admin();
  select * into g from public.entitlement_grants where id = p_grant and revoked_at is null and plan_key is not null;
  if g.id is null then raise exception 'This manual access no longer exists'; end if;
  if not exists (select 1 from public.plans where key = p_plan and archived_at is null) then raise exception 'Plan not found'; end if;
  update public.entitlement_grants set revoked_at = now(), revoked_by = auth.uid() where id = g.id;
  insert into public.entitlement_grants (user_id, plan_key, ends_at, reason, granted_by)
  values (g.user_id, p_plan, p_ends, g.reason, auth.uid()) returning id into gid;
  insert into public.subscription_events (user_id, kind, from_plan, to_plan, details)
  values (g.user_id, 'grant_changed', g.plan_key, p_plan, jsonb_build_object('ends_at', p_ends, 'previous_ends_at', g.ends_at));
  perform public.billing_audit('access.changed', g.user_id, p_plan,
    jsonb_build_object('from_plan', g.plan_key, 'to_plan', p_plan, 'ends_at', p_ends, 'previous_ends_at', g.ends_at, 'grant', gid));
  return gid;
end $$;

create or replace function public.admin_log_signin_email(p_user uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.billing_require_admin();
  perform public.billing_audit('signin_email.sent', p_user, (select email from auth.users where id = p_user), '{}'::jsonb);
end $$;

revoke execute on function public.admin_update_profile(uuid, text, text) from public, anon;
grant execute on function public.admin_update_profile(uuid, text, text) to authenticated;
revoke execute on function public.admin_change_grant(uuid, text, timestamptz) from public, anon;
grant execute on function public.admin_change_grant(uuid, text, timestamptz) to authenticated;
revoke execute on function public.admin_log_signin_email(uuid) from public, anon;
grant execute on function public.admin_log_signin_email(uuid) to authenticated;
