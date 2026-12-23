-- DRAFT (claude/r2-storage-v2). Not applied to any hosted database; the owner applies it on dev. docs/ai/R2-STORAGE.md.
--
-- Lets R2 be the only store of files. Today two things depend on rows of storage.objects, which only Supabase Storage writes:
--   1. who may read, add or delete a file: the row policies on storage.objects;
--   2. whether an upload is really there: seven functions read its owner, size and type.
-- This adds our own record of the files kept on R2 and:
--   * private.object_facts: that record, plus storage.objects for files not (yet) recorded. The seven functions read it instead.
--     Their text is otherwise untouched: they are redefined from their current definitions with only the table name replaced.
--   * public.storage_access: the same predicates the policies call, for a file that has no storage.objects row. The policies
--     themselves are not changed, so the Supabase path keeps working and rolling back the app needs no database change.
--   * public.storage_record / storage_forget: the caller's server records an upload it has read back from R2, or drops one.
--   * three functions for the operator's scripts and the worker (service_role only).
begin;
set local lock_timeout='10s';

create table private.stored_objects (
  bucket_id text not null check (bucket_id in ('lms-course-media','lms-submissions','lms-homework','lms-exams','lms-avatars','lms-website-assets')),
  name text not null check (name <> '' and position('..' in name) = 0),
  owner_id text,
  metadata jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (bucket_id, name)
);
alter table private.stored_objects enable row level security;
revoke all on private.stored_objects from public, anon, authenticated;

-- security_invoker: the view lends no rights of its own (the repository's rule for private views). Only the definer functions read it.
create view private.object_facts with (security_invoker = true) as
  select s.bucket_id, s.name, s.owner_id, s.metadata, s.created_at from private.stored_objects s
  union all
  select o.bucket_id, o.name, o.owner_id::text, o.metadata, coalesce((to_jsonb(o)->>'created_at')::timestamptz, '-infinity')
  from storage.objects o
  where not exists (select 1 from private.stored_objects s where s.bucket_id = o.bucket_id and s.name = o.name);
revoke all on private.object_facts from public, anon, authenticated;

do $$
declare f regprocedure; definition text;
begin
  foreach f in array array[
    'private.account_profile(text,bigint,jsonb)', 'private.complete_media_upload(uuid)', 'private.demo_clear_core(uuid,uuid)',
    'private.exam_upload(uuid,text,uuid,jsonb)', 'private.homework_upload(uuid,text,uuid,uuid,jsonb)',
    'private.review_website_resource(text,uuid,bigint,boolean,text,jsonb)', 'private.worker_storage(text,boolean)']::regprocedure[]
  loop
    definition := pg_catalog.pg_get_functiondef(f);
    if position('storage.objects' in definition) = 0 then raise exception 'expected % to read storage.objects', f; end if;
    execute replace(definition, 'storage.objects', 'private.object_facts');
  end loop;
  -- A function added since this was written would silently miss files that exist only on R2.
  if exists (select 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
             where n.nspname in ('public','private') and p.prokind = 'f' and pg_catalog.pg_get_functiondef(p.oid) like '%storage.objects%') then
    raise exception 'another function still reads storage.objects';
  end if;
end $$;

-- May the caller read, insert or delete this object? One line per policy of storage.objects (scripts/r2-sql.cjs compares the
-- two answers for every fixture file and identity). A delete through Storage also needs to see the row, hence "and read".
create function private.storage_access(p_bucket text, p_path text, p_action text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare may_read boolean; may boolean;
begin
  if p_bucket is null or p_path is null or p_action not in ('read','insert','delete') then return false; end if;
  if p_bucket = 'lms-course-media' then
    if private.current_app_user_id() is null then return false; end if; -- lms_trusted_identity (restrictive)
    if p_action = 'insert' then return private.can_upload_media(p_bucket, p_path) is true; end if; -- lms_objects_insert
    may_read := private.can_download_media(p_bucket, p_path) is true or private.can_review_lesson_upload(p_bucket, p_path) is true
      or private.can_remove_lesson_upload(p_bucket, p_path) is true;
    if p_action = 'read' then return may_read; end if;
    return may_read and private.can_remove_lesson_upload(p_bucket, p_path) is true;
  elsif p_bucket = 'lms-homework' then
    may := private.homework_storage(p_bucket, p_path, p_action) is true;
    if p_action = 'delete' then return may and private.homework_storage(p_bucket, p_path, 'read') is true; end if;
    return may;
  elsif p_bucket = 'lms-exams' then
    if p_action = 'delete' then return false; end if;
    return private.exam_storage(p_bucket, p_path, p_action) is true;
  elsif p_bucket = 'lms-avatars' then
    may := private.account_avatar_access(p_path, p_action) is true;
    if p_action = 'delete' then return may and private.account_avatar_access(p_path, 'read') is true; end if;
    return may;
  end if;
  return false; -- any other bucket has no policy: nobody
end $$;
revoke all on function private.storage_access(text,text,text) from public, anon;
grant execute on function private.storage_access(text,text,text) to authenticated;

create function public.storage_access(p_bucket text, p_path text, p_action text) returns boolean
language sql volatile security invoker set search_path='' as $$ select private.storage_access(p_bucket, p_path, p_action) $$;
revoke all on function public.storage_access(text,text,text) from public, anon;
grant execute on function public.storage_access(text,text,text) to authenticated;

-- Which of these may the caller read (one call for a page of thumbnails).
create function public.storage_access_many(p_bucket text, p_paths text[]) returns table (path text, allowed boolean)
language plpgsql volatile security invoker set search_path='' as $$
begin
  if coalesce(cardinality(p_paths), 0) > 1000 then raise exception 'Too many files' using errcode = '22023'; end if;
  return query select p, private.storage_access(p_bucket, p, 'read') from unnest(p_paths) p;
end $$;
revoke all on function public.storage_access_many(text,text[]) from public, anon;
grant execute on function public.storage_access_many(text,text[]) to authenticated;

-- Record an upload that the server has read back from R2. The facts come from a claim (r2_object) that only the server can put
-- in a token (the same trust as hw_upload, exam_upload and avatar_upload), and only for the caller's own pending upload.
-- The completion functions then apply all their own checks to these facts.
create function private.storage_record(p_bucket text, p_path text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare proof jsonb := auth.jwt()->'r2_object'; me uuid := private.current_app_user_id(); pending boolean; facts jsonb; kept private.stored_objects;
begin
  if me is null or proof is null or proof->>'bucket' is distinct from p_bucket or proof->>'name' is distinct from p_path
    or coalesce(proof->>'size', '') !~ '^[1-9][0-9]{0,11}$' or coalesce(proof->>'mime', '') = '' or coalesce(proof->>'sha256', '') !~ '^[a-f0-9]{64}$' then
    raise exception 'Server verification required' using errcode = '42501';
  end if;
  pending := case p_bucket
    when 'lms-course-media' then exists (select 1 from public.media_assets m where m.bucket = p_bucket and m.object_path = p_path
      and m.uploaded_by = me and m.status = 'pending' and m.upload_expires_at > now())
    when 'lms-homework' then exists (select 1 from private.homework_uploads u where u.path = p_path and u.uploaded_by = me and u.status = 'pending' and u.expires_at > now())
    when 'lms-exams' then exists (select 1 from private.exam_uploads u where u.path = p_path and u.uploaded_by = me and u.status = 'pending' and u.expires_at > clock_timestamp())
    when 'lms-avatars' then exists (select 1 from private.account_avatar_assets a where a.object_path = p_path and a.user_id = me and a.status = 'pending')
    else false end;
  if not pending then raise exception 'No pending upload of yours has this path' using errcode = '42501'; end if;
  facts := jsonb_build_object('size', (proof->>'size')::bigint, 'mimetype', proof->>'mime', 'sha256', proof->>'sha256');
  insert into private.stored_objects (bucket_id, name, owner_id, metadata) values (p_bucket, p_path, auth.jwt()->>'sub', facts)
    on conflict (bucket_id, name) do nothing;
  select * into kept from private.stored_objects s where s.bucket_id = p_bucket and s.name = p_path;
  if kept.metadata is distinct from facts then raise exception 'A different file is already recorded here' using errcode = '23514'; end if;
  return true;
end $$;
revoke all on function private.storage_record(text,text) from public, anon;
grant execute on function private.storage_record(text,text) to authenticated;
create function public.storage_record(p_bucket text, p_path text) returns boolean
language sql volatile security invoker set search_path='' as $$ select private.storage_record(p_bucket, p_path) $$;
revoke all on function public.storage_record(text,text) from public, anon;
grant execute on function public.storage_record(text,text) to authenticated;

-- Drop the record of a file the caller may delete (the server has deleted it from R2). false = not allowed.
create function private.storage_forget(p_bucket text, p_path text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if private.storage_access(p_bucket, p_path, 'delete') is not true then return false; end if;
  delete from private.stored_objects s where s.bucket_id = p_bucket and s.name = p_path;
  return true;
end $$;
revoke all on function private.storage_forget(text,text) from public, anon;
grant execute on function private.storage_forget(text,text) to authenticated;
create function public.storage_forget(p_bucket text, p_path text) returns boolean
language sql volatile security invoker set search_path='' as $$ select private.storage_forget(p_bucket, p_path) $$;
revoke all on function public.storage_forget(text,text) from public, anon;
grant execute on function public.storage_forget(text,text) to authenticated;

-- Operator scripts and the worker (service_role only).
-- Record a file that is still in Supabase Storage, with its own facts, so it stays known after the Supabase bucket is emptied.
create function public.storage_register(p_bucket text, p_name text, p_sha256 text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'sha256 required' using errcode = '22023'; end if;
  insert into private.stored_objects (bucket_id, name, owner_id, metadata, created_at)
    select o.bucket_id, o.name, o.owner_id::text, coalesce(o.metadata, '{}'::jsonb) || jsonb_build_object('sha256', p_sha256),
      coalesce((to_jsonb(o)->>'created_at')::timestamptz, clock_timestamp())
    from storage.objects o where o.bucket_id = p_bucket and o.name = p_name
    on conflict (bucket_id, name) do update set metadata = private.stored_objects.metadata || jsonb_build_object('sha256', p_sha256);
  return exists (select 1 from private.stored_objects s where s.bucket_id = p_bucket and s.name = p_name);
end $$;
create function public.storage_registered(p_bucket text, p_after text default '', p_limit integer default 1000)
returns table (name text, size bigint, sha256 text, mimetype text)
language sql stable security definer set search_path='' as $$
  select s.name, (s.metadata->>'size')::bigint, s.metadata->>'sha256', s.metadata->>'mimetype' from private.stored_objects s
  where s.bucket_id = p_bucket and s.name > p_after order by s.name limit least(greatest(p_limit, 1), 1000)
$$;
create function public.storage_forget_service(p_bucket text, p_names text[]) returns integer
language plpgsql volatile security definer set search_path='' as $$
declare n integer;
begin
  delete from private.stored_objects s where s.bucket_id = p_bucket and s.name = any (p_names);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.storage_register(text,text,text), public.storage_registered(text,text,integer), public.storage_forget_service(text,text[]) from public, anon, authenticated;
grant execute on function public.storage_register(text,text,text), public.storage_registered(text,text,integer), public.storage_forget_service(text,text[]) to service_role;

commit;
