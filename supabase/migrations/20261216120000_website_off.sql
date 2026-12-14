-- Teacher websites, custom domains and the student stage selector are OFF in V1 (owner, 2026-11-16; FIX_LIST A2b-10). DRAFT: not applied
-- anywhere; the owner's chat reviews it and applies it on dev. Applied after the latest migration on its branch; no earlier migration is edited.
--
-- None of these features has a screen. This closes their live surface in the database: no browser role can call their functions, and the
-- anonymous role can no longer use the website_public schema. The code, the tables, the policies and every function body stay as they are
-- (A2b-02 to A2b-05 and A2b-07 to A2b-09 stay deferred: they must be fixed before the feature returns). service_role and postgres keep
-- their privileges. Only revoke statements; no function body, table, policy or other grant is touched, and nothing is granted.
-- public.review_website_resource and private.review_website_resource are service_role only already and are left alone.
--
-- The invoker wrappers in public run the private definers as the caller, so the callers' EXECUTE on the private definers is revoked too.
--
-- TO RESTORE WHEN THE FEATURE RETURNS (exactly the grants of 20261018203119 and 20261019004546):
--   grant usage on schema website_public to anon,authenticated;
--   grant execute on function website_public.catalog(text,uuid,uuid,integer,uuid),website_public.domain_lookup(text),website_public.asset(text,uuid) to anon,authenticated;
--   grant execute on function public.public_teacher_catalog(text,uuid,uuid,integer,uuid),public.resolve_teacher_website(text),public.public_teacher_asset(text,uuid) to anon,authenticated;
--   grant execute on function private.website_command(text,uuid,bigint,jsonb),private.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
--   grant execute on function public.teacher_website_command(text,uuid,bigint,jsonb),public.set_student_stage_preference(uuid,uuid,bigint) to authenticated;
begin;

revoke usage on schema website_public from public,anon,authenticated;

revoke execute on function website_public.catalog(text,uuid,uuid,integer,uuid),website_public.domain_lookup(text),website_public.asset(text,uuid) from public,anon,authenticated;
revoke execute on function public.public_teacher_catalog(text,uuid,uuid,integer,uuid),public.resolve_teacher_website(text),public.public_teacher_asset(text,uuid) from public,anon,authenticated;
revoke execute on function public.teacher_website_command(text,uuid,bigint,jsonb),public.set_student_stage_preference(uuid,uuid,bigint) from public,anon,authenticated;
revoke execute on function private.website_command(text,uuid,bigint,jsonb),private.set_student_stage_preference(uuid,uuid,bigint) from public,anon,authenticated;

notify pgrst,'reload schema';

commit;
