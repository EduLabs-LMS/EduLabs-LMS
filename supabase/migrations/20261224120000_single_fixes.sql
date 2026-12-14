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

-- @@SECTIONS-END@@

-- ---------------------------------------------------------------------------------------
-- Time limits: a create or replace drops the SET clause of a function. lock_timeout = 3 s is set again on every replaced function that had it (the other 76 are untouched).
-- ---------------------------------------------------------------------------------------
-- @@ALTERS-END@@

notify pgrst,'reload schema';

commit;
