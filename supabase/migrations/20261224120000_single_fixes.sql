-- DRAFT migration (audit track H: FIX_LIST group 12, other single fixes). Apply nothing from this file anywhere but the disposable local test database.
-- Frozen: every earlier migration. Each replaced function starts from its LATEST definition (found by git grep over all migrations, and read from the replayed database):
-- @@HEADER-END@@
begin;

-- ---------------------------------------------------------------------------------------
-- A0-14: private.is_enrolled reads the clock like every other enrollment check (clock_timestamp(), not now(): a long transaction no longer sees an enrollment that has ended).
--   starts from 20261001230357 (the only definition); no lock_timeout (a plain read).
-- ---------------------------------------------------------------------------------------
create or replace function private.is_enrolled(offering_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.is_active_user() and exists(select 1 from public.enrollments e join public.course_offerings o on o.id=e.offering_id join public.courses c on c.id=o.course_id join public.organizations g on g.id=c.organization_id where e.offering_id=$1 and e.user_id=(select private.current_app_user_id()) and e.status='active' and (e.expires_at is null or e.expires_at>clock_timestamp()) and (e.enrolled_at is null or e.enrolled_at<=clock_timestamp()) and o.status='active' and c.status='published' and g.status='active') $function$;

-- ---------------------------------------------------------------------------------------
-- A1-06: the last-owner rule counts only owners whose profile is active (a suspended owner cannot sign in, so a space could end with nobody who can).
--   private.protect_last_owner() starts from its latest definition (20261010144028; track E added lock_timeout with alter function).
-- ---------------------------------------------------------------------------------------
create or replace function private.protect_last_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if old.role = 'owner' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active') then
    perform 1 from public.organizations o where o.id = old.organization_id for update;
    if not found then
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end if;
    if not exists (
      select 1 from public.organization_memberships m
      where m.organization_id = old.organization_id and m.user_id <> old.user_id
        and m.role = 'owner' and m.status = 'active'
        and exists (select 1 from public.profiles p where p.id = m.user_id and p.status = 'active')
    ) then
      raise exception 'Organization requires an active owner' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $function$;

-- @@SECTIONS-END@@

-- ---------------------------------------------------------------------------------------
-- Time limits: a create or replace drops the SET clause of a function. lock_timeout = 3 s is set again on every replaced function that had it (the other 76 are untouched).
-- ---------------------------------------------------------------------------------------
alter function private.protect_last_owner() set lock_timeout = '3s';
-- @@ALTERS-END@@

notify pgrst,'reload schema';

commit;
