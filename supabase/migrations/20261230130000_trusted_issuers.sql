-- Trusted sign-in issuers are a per-environment setting, not literals in functions (FIX_LIST A0-11 and A1-03). DRAFT: not applied anywhere; the owner's chat
-- applies it on dev after 20261230120000. One transaction. No earlier migration is edited.
--
-- The problem. 20261010123515_firebase_identity_resolution.sql wrote two issuers into five functions: the Firebase project of production (diagonproduction) and the
-- development Supabase project's own sign-in (gmvouqgjbtbkbhrdruzu). So every environment trusted the same Firebase project (A0-11), a database in a new environment
-- needed a new migration to trust its own Firebase project, and the Supabase issuer, a second door that needs no Firebase account or email check, was trusted (and
-- made identities) everywhere (A1-03).
--
-- The fix. private.trusted_issuers holds the issuers THIS database trusts. The functions read it; the files stay the same in every database.
--   * It is seeded with exactly the two issuers the functions had, so applying this migration changes nothing where it is applied (dev, staging, the local test
--     database): every token that was trusted still is, and every one that was not still is not. The rows keep the rules the functions had: a Firebase token needs
--     email_verified=true, a Supabase token does not.
--   * A new environment sets its own rows after the chain is applied and before anybody signs in (docs/ai/PRODUCTION-MIGRATIONS.md, P1): insert its Firebase project,
--     switch the old row off, and switch the Supabase row off where Supabase sign-up must not make accounts. Nothing here can be done through the Data API: the
--     table is in the private schema and no signed-in or anonymous role has any privilege on it.
--   * A Firebase row must be the project's own: issuer https://securetoken.google.com/<project>, audience <project>, verified email required. A Supabase row is an
--     /auth/v1 issuer with audience 'authenticated'. A trigger refuses a change that would leave no active Firebase issuer (nobody could sign in).
--   * With no active Supabase row, private.create_profile still makes the profile of a new Supabase account but makes NO identity, so that account can sign in
--     nowhere (A1-03), and private.disable_native_identity still disables whatever identity such an account has.
--
-- Functions replaced (each starts from its latest body; only the issuer literals change):
--   private.is_trusted_identity_token  now SECURITY DEFINER (it must read the private table; it returns a boolean only), STABLE, empty search_path, same grants.
--   private.create_profile             the identity of a new Supabase account uses the active Supabase issuer, if there is one.
--   private.disable_native_identity    matches the account by provider and subject (no issuer literal).
--   private.onboard_firebase_profile   the issuer must be an active Firebase row (was: equal to the literal). lock_timeout 3s is set again.
--   private.revoke_my_firebase_identity  the same.
-- current_app_user_id() is not touched: it matches the token to its identity row by issuer and subject and asks is_trusted_identity_token().
begin;

create table private.trusted_issuers (
 issuer text primary key check (issuer ~ '^https://[^[:space:]]+$' and length(issuer)<=200),
 provider text not null check (provider in ('firebase','supabase')),
 audience text not null check (length(audience) between 1 and 128),
 require_verified_email boolean not null,
 active boolean not null default true,
 note text check (length(note)<=500),
 created_at timestamptz not null default now(),
 check (provider<>'firebase' or (issuer='https://securetoken.google.com/'||audience and require_verified_email)),
 check (provider<>'supabase' or (issuer ~ '/auth/v1$' and audience='authenticated'))
);
alter table private.trusted_issuers enable row level security;
revoke all on private.trusted_issuers from public,anon,authenticated,service_role;
comment on table private.trusted_issuers is 'The token issuers this database trusts, per environment (A0-11, A1-03). Private: set by the operator with SQL, never through the Data API. At least one active Firebase issuer must remain.';

insert into private.trusted_issuers(issuer,provider,audience,require_verified_email,active,note) values
 ('https://securetoken.google.com/diagonproduction','firebase','diagonproduction',true,true,'Seeded by 20261230130000: the Firebase project the functions trusted before this table existed.'),
 ('https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','supabase','authenticated',false,true,'Seeded by 20261230130000: the development project''s own sign-in, trusted where tests run. Switch it off in an environment where Supabase sign-up must not make accounts.');

-- Nobody may be locked out by one statement: after any change there is still an active Firebase issuer.
create function private.trusted_issuers_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from private.trusted_issuers where provider='firebase' and active) then
  raise exception 'At least one active Firebase issuer is required' using errcode='23514';
 end if;
 return null;
end$$;
revoke all on function private.trusted_issuers_guard() from public,anon,authenticated;
create constraint trigger trusted_issuers_guard after update or delete on private.trusted_issuers deferrable initially deferred for each row execute function private.trusted_issuers_guard();

create or replace function private.is_trusted_identity_token() returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(auth.jwt()->>'role'='authenticated' and exists(
  select 1 from private.trusted_issuers t
  where t.active and t.issuer=auth.jwt()->>'iss' and t.audience=auth.jwt()->>'aud'
   and (not t.require_verified_email or auth.jwt()->>'email_verified'='true')
 ),false)
$$;
revoke all on function private.is_trusted_identity_token() from public,anon;
grant execute on function private.is_trusted_identity_token() to authenticated;

create or replace function private.create_profile() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into public.profiles(id,display_name) values(new.id,left(new.raw_user_meta_data->>'display_name',128)) on conflict(id) do nothing;
 -- The identity of a Supabase account exists only where this database trusts the Supabase issuer.
 insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 select new.id,'supabase',t.issuer,new.id::text,now() from private.trusted_issuers t where t.provider='supabase' and t.active order by t.issuer limit 1;
 return new;
end $$;

create or replace function private.disable_native_identity() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update private.external_identities set status='disabled'
 where provider='supabase' and subject=old.id::text;
 return old;
end $$;

create or replace function private.onboard_firebase_profile() returns uuid
language plpgsql security definer set search_path='' set lock_timeout='3s' as $$
declare identity private.external_identities; profile uuid; claims jsonb := auth.jwt();
begin
 if not private.is_trusted_identity_token()
 or not exists(select 1 from private.trusted_issuers t where t.provider='firebase' and t.active and t.issuer=claims->>'iss')
 or coalesce(length(claims->>'sub'),0) not between 1 and 128
 or coalesce(claims->>'auth_time','') !~ '^[0-9]{1,12}$'
 then raise exception 'Verified Firebase identity required' using errcode='42501'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended((claims->>'iss') || ':' || (claims->>'sub'),0));
 select * into identity from private.external_identities where issuer=claims->>'iss' and subject=claims->>'sub' for update;
 if found then
  profile := private.current_app_user_id();
  if profile is null then raise exception 'Identity unavailable' using errcode='42501'; end if;
  return profile;
 end if;
 profile := gen_random_uuid();
 insert into public.profiles(id,display_name) values(profile,left(claims->>'name',128));
 insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
 values(profile,'firebase',claims->>'iss',claims->>'sub',now());
 return profile;
end $$;

create or replace function private.revoke_my_firebase_identity() returns void
language plpgsql security definer set search_path='' as $$
begin
 if not private.is_trusted_identity_token()
 or not exists(select 1 from private.trusted_issuers t where t.provider='firebase' and t.active and t.issuer=auth.jwt()->>'iss')
 then raise exception 'Verified Firebase identity required' using errcode='42501'; end if;
 update private.external_identities set tokens_valid_after=now()
 where provider='firebase' and issuer=auth.jwt()->>'iss' and subject=auth.jwt()->>'sub';
end $$;

notify pgrst,'reload schema';

commit;
