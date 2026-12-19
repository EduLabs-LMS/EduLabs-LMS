-- Disposable local PostgreSQL only; everything rolls back; synthetic people only. Covers migration 20261230130000_trusted_issuers.sql (run with every earlier migration
-- applied): the trusted sign-in issuers are rows of private.trusted_issuers, not literals in five functions (FIX_LIST A0-11, A1-03).
-- Simulated gateway claims test PostgreSQL's decision, not Firebase's signature check (that is the app's job, server/services/firebase-auth.ts).
begin;
create temp table ti_results(name text primary key);
grant select,insert on ti_results to authenticated,anon,service_role;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin
 if v is distinct from true then raise exception 'FAILED %',label; end if;
 insert into pg_temp.ti_results values(label);end$$;
-- The statement must fail with this SQLSTATE (as whoever is current).
create function pg_temp.fails(stmt text,code text,label text) returns void language plpgsql as $$declare c text;begin
 begin execute stmt; exception when others then get stacked diagnostics c=returned_sqlstate; end;
 if c is distinct from code then raise exception 'FAILED % (wanted %, got %)',label,code,c; end if;
 insert into pg_temp.ti_results values(label);end$$;
create function pg_temp.claims(c jsonb) returns void language sql as $$select set_config('request.jwt.claims',c::text,true)$$;
create function pg_temp.sb(u uuid) returns void language sql as $$select pg_temp.claims(jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub',u::text))$$;
create function pg_temp.fb(project text,subject text,verified boolean default true) returns void language sql as $$
 select pg_temp.claims(jsonb_build_object('iss','https://securetoken.google.com/'||project,'aud',project,'role','authenticated','email_verified',verified,'auth_time',floor(extract(epoch from now()))::bigint,'sub',subject,'name','Synthetic Person'))$$;
-- What migration 12 decided, written out again, to compare with the table-driven function for every combination of claims.
create function pg_temp.old_trusted(c jsonb) returns boolean language sql as $$
 select coalesce(c->>'role'='authenticated' and (
  (c->>'iss'='https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1' and c->>'aud'='authenticated')
  or (c->>'iss'='https://securetoken.google.com/diagonproduction' and c->>'aud'='diagonproduction' and c->>'email_verified'='true')
 ),false)$$;
create function pg_temp.new_trusted(c jsonb) returns boolean language plpgsql as $$declare r boolean;begin
 perform pg_temp.claims(c); execute 'set local role authenticated'; select private.is_trusted_identity_token() into r; execute 'reset role'; return r;end$$;

-- ------------------------------------------------------------------ the table
select pg_temp.ok(to_regclass('private.trusted_issuers') is not null and to_regclass('public.trusted_issuers') is null,'the table is in the private schema only');
select pg_temp.ok((select relrowsecurity from pg_class where oid='private.trusted_issuers'::regclass),'row level security is on');
select pg_temp.ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r, unnest(array['select','insert','update','delete','truncate','references','trigger']) p
  where has_table_privilege(r,'private.trusted_issuers',p)),'no API role has any privilege on the table');
select pg_temp.ok((select count(*) from private.trusted_issuers)=2
  and exists(select 1 from private.trusted_issuers where issuer='https://securetoken.google.com/diagonproduction' and provider='firebase' and audience='diagonproduction' and require_verified_email and active)
  and exists(select 1 from private.trusted_issuers where issuer='https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1' and provider='supabase' and audience='authenticated' and not require_verified_email and active),
  'seeded with exactly the two issuers the functions trusted before, both on, with the rules they had');
select pg_temp.fails($$insert into private.trusted_issuers values('https://securetoken.google.com/diagonproduction','firebase','diagonproduction',true)$$,'23505','an issuer is listed once');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://securetoken.google.com/a','firebase','b',true)$$,'23514','a Firebase issuer must match its audience (the project)');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://securetoken.google.com/a','firebase','a',false)$$,'23514','a Firebase issuer always needs a verified email');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://accounts.example.invalid/x','firebase','x',true)$$,'23514','a Firebase issuer is the securetoken address of its project');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://abc.supabase.co/auth/v1','supabase','somebody-else',false)$$,'23514','a Supabase issuer has the audience authenticated');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://abc.supabase.co/rest/v1','supabase','authenticated',false)$$,'23514','a Supabase issuer is an /auth/v1 address');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('http://securetoken.google.com/a','firebase','a',true)$$,'23514','an issuer is https');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://x y/auth/v1','supabase','authenticated',false)$$,'23514','an issuer has no spaces');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://abc.supabase.co/auth/v1','other','authenticated',false)$$,'23514','only the two providers');
-- Nobody locks everybody out with one statement.
set constraints all immediate;
select pg_temp.fails($$update private.trusted_issuers set active=false where provider='firebase'$$,'23514','the last active Firebase issuer cannot be switched off');
select pg_temp.fails($$delete from private.trusted_issuers where provider='firebase'$$,'23514','the last active Firebase issuer cannot be deleted');
set constraints all deferred;

-- ------------------------------------------------------------------ the function: same answer as migration 12 for 360 combinations of claims
do $$declare n integer:=0; i text; a text; r text; v text; c jsonb; want boolean; got boolean;begin
 foreach i in array array['https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','https://securetoken.google.com/diagonproduction','https://securetoken.google.com/other-project','https://abc.supabase.co/auth/v1','~'] loop
  foreach a in array array['authenticated','diagonproduction','other-project','~'] loop
   foreach r in array array['authenticated','anon','~'] loop
    foreach v in array array['true','false','yes','~'] loop
     c:='{}'::jsonb;
     if i<>'~' then c:=c||jsonb_build_object('iss',i); end if;
     if a<>'~' then c:=c||jsonb_build_object('aud',a); end if;
     if r<>'~' then c:=c||jsonb_build_object('role',r); end if;
     if v='true' then c:=c||'{"email_verified":true}'; elsif v='false' then c:=c||'{"email_verified":false}'; elsif v='yes' then c:=c||'{"email_verified":"yes"}'; end if;
     want:=pg_temp.old_trusted(c); got:=pg_temp.new_trusted(c);
     if want is distinct from got then raise exception 'FAILED trust differs for % (old %, new %)',c,want,got; end if;
     n:=n+1;
    end loop;
   end loop;
  end loop;
 end loop;
 insert into pg_temp.ti_results values('is_trusted_identity_token answers like migration 12 for '||n||' combinations of claims');
end$$;
select pg_temp.ok(pg_temp.new_trusted('{}'::jsonb)=false and pg_temp.new_trusted('{"role":"authenticated"}'::jsonb)=false,'no claims, or no issuer: not trusted');
select pg_temp.ok(not has_function_privilege('anon','private.is_trusted_identity_token()','execute') and has_function_privilege('authenticated','private.is_trusted_identity_token()','execute'),'the trust function is callable by signed-in users only, as before');
select pg_temp.ok((select p.prosecdef and p.provolatile='s' and p.proconfig=array['search_path=""'] from pg_proc p where p.oid='private.is_trusted_identity_token()'::regprocedure),'it is stable, security definer (it reads the private table), with an empty search_path');

-- ------------------------------------------------------------------ no issuer literal is left in any function of the app's schemas
select pg_temp.ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and (p.prosrc like '%diagonproduction%' or p.prosrc like '%gmvouqgjbtbkbhrdruzu%' or p.prosrc like '%securetoken.google.com/%')),
  'no function in public or private holds an issuer literal');
select pg_temp.ok((select bool_and(p.prosecdef and p.proconfig @> array['search_path=""']) from pg_proc p where p.oid in ('private.create_profile()'::regprocedure,'private.disable_native_identity()'::regprocedure,'private.onboard_firebase_profile()'::regprocedure,'private.revoke_my_firebase_identity()'::regprocedure,'private.trusted_issuers_guard()'::regprocedure)),'the replaced functions stay security definer with an empty search_path');
select pg_temp.ok((select p.proconfig @> array['lock_timeout=3s'] from pg_proc p where p.oid='private.onboard_firebase_profile()'::regprocedure),'onboarding keeps its 3 second lock timeout');
select pg_temp.ok(has_function_privilege('authenticated','private.onboard_firebase_profile()','execute') and has_function_privilege('authenticated','private.revoke_my_firebase_identity()','execute')
  and not has_function_privilege('anon','private.onboard_firebase_profile()','execute') and not has_function_privilege('anon','private.revoke_my_firebase_identity()','execute')
  and not has_function_privilege('authenticated','private.create_profile()','execute') and not has_function_privilege('authenticated','private.disable_native_identity()','execute')
  and not has_function_privilege('authenticated','private.trusted_issuers_guard()','execute'),'grants as before; the trigger functions and the guard are not callable by API roles');
select pg_temp.ok((select bool_and(pg_get_functiondef(f::regprocedure) not like '%auth.uid()%') from unnest(array['private.is_trusted_identity_token()','private.create_profile()','private.disable_native_identity()','private.onboard_firebase_profile()','private.revoke_my_firebase_identity()']) f),'none of them resolves a caller with auth.uid()');

-- ------------------------------------------------------------------ nothing changes where the migration is applied: the seeded sign-ins still resolve, the strangers still do not
create temp table ti_people as select p.id from public.profiles p order by p.id limit 4;
select pg_temp.ok((select count(*)=4 from ti_people),'four seed profiles to sign in as');
insert into private.external_identities(profile_id,provider,issuer,subject,verified_at)
select id,'firebase','https://securetoken.google.com/diagonproduction','ti-fixture-'||right(id::text,12),now() from ti_people where id=(select id from ti_people order by id limit 1);
select pg_temp.ok((select count(*)=1 from private.external_identities where subject like 'ti-fixture-%'),'one Firebase fixture identity');
do $$declare p uuid:=(select id from ti_people order by id limit 1); s uuid:=(select id from ti_people order by id desc limit 1); got uuid;begin
 perform pg_temp.fb('diagonproduction','ti-fixture-'||right(p::text,12)); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is distinct from p then raise exception 'FAILED the Firebase fixture does not resolve (%)',got; end if;
 perform pg_temp.sb(s); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is distinct from s then raise exception 'FAILED the Supabase sign-in does not resolve (%)',got; end if;
 insert into pg_temp.ti_results values('current_app_user_id resolves a Firebase and a Supabase sign-in as before');
 perform pg_temp.fb('other-project','ti-fixture-'||right(p::text,12)); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is not null then raise exception 'FAILED another Firebase project resolved a person (%)',got; end if;
 perform pg_temp.fb('diagonproduction','ti-fixture-'||right(p::text,12),false); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is not null then raise exception 'FAILED an unverified email resolved a person'; end if;
 insert into pg_temp.ti_results values('another project, or an unverified email, is nobody');
end$$;

-- ------------------------------------------------------------------ an environment with its own Firebase project (set by the operator with SQL; no migration)
insert into private.trusted_issuers(issuer,provider,audience,require_verified_email,note) values('https://securetoken.google.com/edu-env-test','firebase','edu-env-test',true,'test');
select pg_temp.ok(pg_temp.new_trusted(jsonb_build_object('iss','https://securetoken.google.com/edu-env-test','aud','edu-env-test','role','authenticated','email_verified',true)),'a newly added project is trusted');
select pg_temp.ok(not pg_temp.new_trusted(jsonb_build_object('iss','https://securetoken.google.com/edu-env-test','aud','diagonproduction','role','authenticated','email_verified',true)),'its issuer with another project''s audience is not');
select pg_temp.ok(not pg_temp.new_trusted(jsonb_build_object('iss','https://securetoken.google.com/edu-env-test','aud','edu-env-test','role','authenticated','email_verified',false)),'its tokens need a verified email too');
do $$declare got uuid; me uuid; again uuid; n bigint;begin
 perform pg_temp.fb('edu-env-test','ti-new-person-1'); execute 'set local role authenticated';
 select private.onboard_firebase_profile() into me; select private.onboard_firebase_profile() into again; select private.current_app_user_id() into got; execute 'reset role';
 if me is null or me<>again or me is distinct from got then raise exception 'FAILED onboarding on the new project (%,%,%)',me,again,got; end if;
 select count(*) into n from private.external_identities where issuer='https://securetoken.google.com/edu-env-test' and subject='ti-new-person-1' and status='active';
 if n<>1 then raise exception 'FAILED onboarding made % identities',n; end if;
 insert into pg_temp.ti_results values('onboarding on the new project makes one profile and one identity, and is repeatable');
 execute 'set local role authenticated'; perform private.revoke_my_firebase_identity(); select private.current_app_user_id() into got; execute 'reset role';
 if got is not null then raise exception 'FAILED a revoked sign-in still resolves'; end if;
 insert into pg_temp.ti_results values('revoking on the new project works');
end$$;
-- The old project is switched off: its tokens stop at once, and nobody can onboard or revoke with it.
update private.trusted_issuers set active=false where issuer='https://securetoken.google.com/diagonproduction';
select pg_temp.ok(not pg_temp.new_trusted(jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true)),'a project switched off is not trusted');
do $$declare p uuid:=(select id from ti_people order by id limit 1); got uuid;begin
 perform pg_temp.fb('diagonproduction','ti-fixture-'||right(p::text,12)); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is not null then raise exception 'FAILED a switched-off project still resolves a person'; end if;
 insert into pg_temp.ti_results values('its people cannot sign in');
end$$;
select pg_temp.fb('diagonproduction','ti-brand-new');
set local role authenticated;
select pg_temp.fails('select private.onboard_firebase_profile()','42501','a switched-off project cannot onboard');
select pg_temp.fails('select private.revoke_my_firebase_identity()','42501','a switched-off project cannot revoke');
reset role;
-- and switching it back on brings it back (nothing was deleted)
update private.trusted_issuers set active=true where issuer='https://securetoken.google.com/diagonproduction';
select pg_temp.ok(pg_temp.new_trusted(jsonb_build_object('iss','https://securetoken.google.com/diagonproduction','aud','diagonproduction','role','authenticated','email_verified',true)),'a project switched on again: trusted again');
select pg_temp.fb('diagonproduction','ti-brand-new');
set local role authenticated;
select pg_temp.ok(private.onboard_firebase_profile() is not null,'the project that is on can onboard');
reset role;
-- a Firebase token with a Supabase-looking issuer is never a Firebase onboarding (the row's provider decides)
select pg_temp.claims(jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','x','auth_time',floor(extract(epoch from now()))::bigint,'email_verified',true));
set local role authenticated;
select pg_temp.fails('select private.onboard_firebase_profile()','42501','the Supabase issuer cannot be used to onboard a Firebase identity');
reset role;

-- ------------------------------------------------------------------ Supabase sign-in off (production): no identity for new accounts, no sign-in for old ones
create temp table ti_acct(id uuid);
insert into ti_acct values('f1000000-0000-0000-0000-0000000000a1'),('f1000000-0000-0000-0000-0000000000a2');
insert into auth.users(id,email) select id,'ti-'||right(id::text,4)||'@example.invalid' from ti_acct where id='f1000000-0000-0000-0000-0000000000a1';
select pg_temp.ok(exists(select 1 from public.profiles where id='f1000000-0000-0000-0000-0000000000a1')
  and exists(select 1 from private.external_identities where profile_id='f1000000-0000-0000-0000-0000000000a1' and provider='supabase' and issuer='https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1' and subject='f1000000-0000-0000-0000-0000000000a1' and status='active'),
  'while the Supabase issuer is on, a new account gets its profile and its identity, as before');
update private.trusted_issuers set active=false where provider='supabase';
select pg_temp.ok(not pg_temp.new_trusted(jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated')),'a Supabase token is not trusted once its issuer is off');
do $$declare got uuid;begin
 perform pg_temp.sb('f1000000-0000-0000-0000-0000000000a1'); execute 'set local role authenticated'; select private.current_app_user_id() into got; execute 'reset role';
 if got is not null then raise exception 'FAILED a Supabase account still signs in with the issuer off'; end if;
 insert into pg_temp.ti_results values('with the Supabase issuer off even an existing Supabase account is nobody');
end$$;
insert into auth.users(id,email) values('f1000000-0000-0000-0000-0000000000a2','ti-a2@example.invalid');
select pg_temp.ok(exists(select 1 from public.profiles where id='f1000000-0000-0000-0000-0000000000a2')
  and not exists(select 1 from private.external_identities where profile_id='f1000000-0000-0000-0000-0000000000a2'),
  'with the Supabase issuer off a new account gets its profile row but NO identity (A1-03)');
delete from auth.users where id='f1000000-0000-0000-0000-0000000000a1';
select pg_temp.ok(not exists(select 1 from private.external_identities where subject='f1000000-0000-0000-0000-0000000000a1' and provider='supabase' and status='active'),
  'deleting a Supabase account leaves no active identity, whatever the issuer setting');
update private.trusted_issuers set active=true where provider='supabase';
select pg_temp.ok(pg_temp.new_trusted(jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated')),'the Supabase issuer switched on again: trusted again');

-- ------------------------------------------------------------------ the Data API cannot read or change the setting
set local role authenticated;
select pg_temp.fails('select * from private.trusted_issuers','42501','a signed-in user cannot read the issuers');
select pg_temp.fails($$update private.trusted_issuers set active=false$$,'42501','a signed-in user cannot switch an issuer off');
select pg_temp.fails($$insert into private.trusted_issuers(issuer,provider,audience,require_verified_email) values('https://securetoken.google.com/mine','firebase','mine',true)$$,'42501','a signed-in user cannot trust a project');
reset role;
set local role anon;
select pg_temp.fails('select * from private.trusted_issuers','42501','an anonymous visitor cannot read the issuers');
reset role;
set local role service_role;
select pg_temp.fails('select * from private.trusted_issuers','42501','the service role has no access either (nothing in the app uses it)');
reset role;

select jsonb_build_object('trusted_issuers_tests',(select count(*) from ti_results)) as ti_tests;
rollback;
