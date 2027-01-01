-- DRAFT (claude/project-thread-2p5wew). Not applied to any hosted database; the owner applies it on dev. docs/ai/LESSON-VIDEOS.md.
--
-- A teacher uploads a protected video into a lesson part. 20261231170000 linked a video by the operator only; this adds the teacher's way,
-- still without letting anyone name a video:
--   * private.segment_videos gains the upload's state. A row the operator links stays what it was: playable, with no job.
--   * lesson_video_begin: may this person upload here, and is there room in the plan? Asked before the video platform is.
--   * lesson_video_link / lesson_video_progress: write what the SERVER learnt from the video platform. Both read it from a claim in the
--     caller's token (`lesson_video`) that only the Firebase Admin SDK can put there, the boundary storage_record already uses
--     (20261231160000). A video id, a state or a length sent by a browser is never read.
--   * lesson_video_remove, lesson_videos: remove a part's video; the states of one lesson's videos, for its staff.
--   * video_pass_subject also answers the state and the public id of the content key.
--   * A part whose video is ready or being prepared counts as having content, so it can be published.
--   * private.retired_videos: videos no lesson part uses any more. The platform keeps the files; the operator disables them from this list.
begin;
set local lock_timeout='10s';

-- ---------------------------------------------------------------------------------------
-- 1. Tables.
-- ---------------------------------------------------------------------------------------
alter table private.segment_videos
  add column playable boolean not null default true,
  add column key_id text check (key_id ~ '^[0-9a-f]{32}$'),
  add column job_id text check (job_id ~ '^j-[a-z0-9]{8,64}$'),
  add column job_state text check (job_state in ('uploading','processing','ready','failed')),
  add column failure text check (failure in ('cancelled','file','encoding')),
  add column filename text check (length(filename) between 1 and 200),
  add column updated_at timestamptz not null default clock_timestamp(),
  add constraint segment_videos_job check ((job_id is null) = (job_state is null)),
  add constraint segment_videos_failure check (failure is null or job_state is not distinct from 'failed');
create unique index segment_videos_job_idx on private.segment_videos(job_id) where job_id is not null;
create index segment_videos_video_idx on private.segment_videos(video_id);

create table private.retired_videos (
  video_id text primary key,
  job_id text,
  retired_at timestamptz not null default clock_timestamp()
);
alter table private.retired_videos enable row level security;
revoke all on private.retired_videos from public, anon, authenticated;
grant select, delete on private.retired_videos to service_role;
comment on table private.retired_videos is 'Videos of the video platform that no lesson part uses any more (removed, or deleted with their part). The operator disables them there and deletes the row.';

-- Every way a link ends: removed, replaced by another video, or deleted with its part, lesson, chapter or course.
create function private.retire_segment_video() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not exists (select 1 from private.segment_videos v where v.video_id = old.video_id) then
    insert into private.retired_videos(video_id, job_id) values (old.video_id, old.job_id)
    on conflict (video_id) do update set job_id = excluded.job_id, retired_at = clock_timestamp();
  end if;
  return null;
end $$;
create trigger retire_segment_video after delete or update of video_id on private.segment_videos
  for each row execute function private.retire_segment_video();
create function private.keep_segment_video() returns trigger language plpgsql security definer set search_path='' as $$
begin delete from private.retired_videos r where r.video_id = new.video_id; return null; end $$;
create trigger keep_segment_video after insert or update of video_id on private.segment_videos
  for each row execute function private.keep_segment_video();

-- ---------------------------------------------------------------------------------------
-- 2. Helpers.
-- ---------------------------------------------------------------------------------------
-- The caller may edit this part's lesson now. The same rule, words and codes as edit_learning_content, which every other part change goes through.
create function private.lesson_video_editor(p_course uuid, p_segment uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if private.can_edit_course(p_course) is not true then raise exception 'Content editing denied' using errcode='42501'; end if;
  if exists(select 1 from public.courses c where c.id=p_course and c.status='archived') then raise exception 'Course archived' using errcode='PT409',detail='{"reasons":["archived"]}'; end if;
  if not exists(select 1 from public.lesson_segments s join public.lessons l on l.id=s.lesson_id join public.course_modules m on m.id=l.module_id
                where s.id=p_segment and m.course_id=p_course) then raise exception 'Content unavailable' using errcode='42501'; end if;
end $$;

-- What the server learnt from the video platform, from the token it made for this one call (at most 90 seconds old). Null fields are refused by each reader.
create function private.lesson_video_proof(p_kind text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare proof jsonb := auth.jwt()->'lesson_video';
begin
  if private.current_app_user_id() is null or proof is null or proof->>'kind' is distinct from p_kind
     or coalesce(auth.jwt()->>'iat','') !~ '^[0-9]{1,12}$' or (auth.jwt()->>'iat')::bigint < extract(epoch from clock_timestamp()) - 90
     or coalesce(proof->>'video','') !~ '^v-[a-z0-9]{10}$' or coalesce(proof->>'job','') !~ '^j-[a-z0-9]{8,64}$' then
    raise exception 'Server verification required' using errcode='42501'; end if;
  return proof;
end $$;

-- A part's video that a student can watch now or soon: what publishing the part needs.
create function private.segment_has_video(p_segment uuid) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.segment_videos v where v.segment_id=p_segment and (v.playable or v.job_state='processing')) $$;

create function private.lesson_video_view(v private.segment_videos) returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('segmentId',v.segment_id,'videoId',v.video_id,'jobId',v.job_id,'state',coalesce(v.job_state,'ready'),'playable',v.playable,
    'failure',v.failure,'filename',v.filename,'updatedAt',v.updated_at) $$;

-- ---------------------------------------------------------------------------------------
-- 3. The teacher's calls.
-- ---------------------------------------------------------------------------------------
-- Before the platform is asked for an upload. Answers the part's title and the video it has now (an upload there replaces its media).
create function private.lesson_video_begin(p_course uuid, p_segment uuid) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare part record; has boolean;
begin
  perform private.lesson_video_editor(p_course, p_segment);
  select s.title, s.video_url, s.video_asset_id into part from public.lesson_segments s where s.id=p_segment;
  if part.video_url is not null or part.video_asset_id is not null then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  has := exists(select 1 from private.segment_videos v where v.segment_id=p_segment);
  if not has then perform private.plan_check(private.course_space(p_course),'video_seconds',1); end if;
  return jsonb_build_object('title',part.title,'video',(select private.lesson_video_view(v) from private.segment_videos v where v.segment_id=p_segment));
end $$;

-- The platform opened an upload for this part. The claim names the part, so a token made for one part links no other.
create function private.lesson_video_link(p_course uuid, p_segment uuid) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare proof jsonb := private.lesson_video_proof('link'); row_ private.segment_videos;
begin
  if proof->>'segment' is distinct from p_segment::text then raise exception 'Server verification required' using errcode='42501'; end if;
  perform private.lesson_video_editor(p_course, p_segment);
  -- Locks the part, so a link set by the ordinary editor at the same moment is seen here, or waits and is seen by nobody as a second video.
  perform 1 from public.lesson_segments s where s.id=p_segment and s.video_url is null and s.video_asset_id is null for no key update;
  if not found then raise exception 'Content changed. Reload.' using errcode='PT409'; end if;
  if exists(select 1 from private.segment_videos v where v.video_id=proof->>'video' and v.segment_id<>p_segment) then
    raise exception 'Video belongs to another part' using errcode='42501'; end if;
  insert into private.segment_videos as v (segment_id, video_id, playable, job_id, job_state, filename)
  values (p_segment, proof->>'video', false, proof->>'job', 'uploading', nullif(left(proof->>'filename',200),''))
  on conflict (segment_id) do update set
    -- New media for the same video: what plays now keeps playing until the new one is ready.
    playable = case when v.video_id=excluded.video_id then v.playable else false end,
    key_id = case when v.video_id=excluded.video_id then v.key_id end,
    video_id = excluded.video_id, job_id = excluded.job_id, job_state = 'uploading', failure = null, filename = excluded.filename, updated_at = clock_timestamp()
  returning * into row_;
  return private.lesson_video_view(row_);
end $$;

-- The platform's answer about one job. Any signed-in person's request may carry it (a student opening the lesson is how the last step is often
-- noticed): the facts are the server's, not theirs. False: another upload has replaced that job, or the video was removed.
create function private.lesson_video_progress() returns boolean
language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare proof jsonb := private.lesson_video_proof('progress'); seconds_ integer;
begin
  if coalesce(proof->>'state','') not in ('uploading','processing','ready','failed') or jsonb_typeof(proof->'playable') is distinct from 'boolean'
     or (proof->>'state'='ready' and not (proof->>'playable')::boolean) then raise exception 'Server verification required' using errcode='42501'; end if;
  update private.segment_videos v set job_state=proof->>'state', playable=(proof->>'playable')::boolean, key_id=proof->>'key',
    failure=case when proof->>'state'='failed' then coalesce(proof->>'failure','encoding') end, updated_at=clock_timestamp()
  where v.video_id=proof->>'video' and v.job_id=proof->>'job';
  if not found then return false; end if;
  if coalesce(proof->>'seconds','') ~ '^[0-9]{1,5}$' then
    seconds_ := least(greatest((proof->>'seconds')::integer,1),86400);
    perform private.set_video_duration(proof->>'video', seconds_);
  end if;
  return true;
end $$;

-- Answers the removed row, so the server can close an upload that was still open.
create function private.lesson_video_remove(p_course uuid, p_segment uuid) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='3s' as $$
declare row_ private.segment_videos; gone jsonb;
begin
  perform private.lesson_video_editor(p_course, p_segment);
  select * into row_ from private.segment_videos v where v.segment_id=p_segment for update;
  if not found then return null; end if;
  -- The edit_segment rule, from the other side: a published part never ends up with nothing in it.
  if exists(select 1 from public.lesson_segments s where s.id=p_segment and s.status='published' and nullif(trim(s.description),'') is null
      and not exists(select 1 from public.lesson_resources r where r.segment_id=s.id) and not exists(select 1 from public.lesson_blocks b where b.lesson_id=s.lesson_id))
    and private.segment_has_video(p_segment) then raise exception 'Add video, notes or a resource first' using errcode='23514'; end if;
  gone := private.lesson_video_view(row_);
  delete from private.segment_videos where segment_id=p_segment;
  return gone;
end $$;

-- One lesson's videos, for whoever may open its editor (course_structure's rule).
create function private.lesson_videos(p_course uuid, p_lesson uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if private.can_edit_course(p_course) is not true and private.is_course_staff(p_course) is not true then raise exception 'Course unavailable' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(private.lesson_video_view(v) order by v.segment_id) from private.segment_videos v
    join public.lesson_segments s on s.id=v.segment_id join public.lessons l on l.id=s.lesson_id join public.course_modules m on m.id=l.module_id
    where l.id=p_lesson and m.course_id=p_course),'[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------------------
-- 4. The pass: the same people as before (can_view_segment), plus the video's state.
-- ---------------------------------------------------------------------------------------
create or replace function private.video_pass_subject(p_course uuid, p_segment uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := (select private.current_app_user_id());
begin
  -- One answer for "no such part", "another course" and "not allowed", so nothing about other people's courses is learnt.
  if me is null or p_course is null or p_segment is null or private.can_view_segment(p_segment) is not true
     or not exists (select 1 from public.lesson_segments s join public.lessons l on l.id = s.lesson_id
                    join public.course_modules m on m.id = l.module_id where s.id = p_segment and m.course_id = p_course)
  then raise exception 'Video unavailable' using errcode = '42501'; end if;
  return (select jsonb_build_object('user_id', p.id, 'name', p.display_name, 'video_id', v.video_id,
            'playable', v.playable, 'job_id', v.job_id, 'job_state', v.job_state, 'key_id', v.key_id)
          from private.segment_videos v join public.profiles p on p.id = me where v.segment_id = p_segment);
end $$;

-- ---------------------------------------------------------------------------------------
-- 5. Publishing a part: a protected video is content. One condition is added to edit_learning_content; the rest of its text is untouched.
-- ---------------------------------------------------------------------------------------
do $$
declare f regprocedure := 'private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)'; definition text := pg_catalog.pg_get_functiondef(f);
  old_ constant text := 'and not exists(select 1 from public.lesson_resources r where r.segment_id=p_id) and not exists(select 1 from public.lesson_blocks b where b.lesson_id=parent)';
begin
  if (length(definition)-length(replace(definition,old_,'')))/length(old_) <> 1 then raise exception 'edit_learning_content is not the version this migration was written for'; end if;
  execute replace(definition, old_, old_ || ' and not private.segment_has_video(p_id)');
end $$;

-- ---------------------------------------------------------------------------------------
-- 6. Wrappers and grants.
-- ---------------------------------------------------------------------------------------
create function public.lesson_video_begin(p_course uuid, p_segment uuid) returns jsonb language sql volatile security invoker set search_path='' as $$ select private.lesson_video_begin(p_course,p_segment) $$;
create function public.lesson_video_link(p_course uuid, p_segment uuid) returns jsonb language sql volatile security invoker set search_path='' as $$ select private.lesson_video_link(p_course,p_segment) $$;
create function public.lesson_video_progress() returns boolean language sql volatile security invoker set search_path='' as $$ select private.lesson_video_progress() $$;
create function public.lesson_video_remove(p_course uuid, p_segment uuid) returns jsonb language sql volatile security invoker set search_path='' as $$ select private.lesson_video_remove(p_course,p_segment) $$;
create function public.lesson_videos(p_course uuid, p_lesson uuid) returns jsonb language sql stable security invoker set search_path='' as $$ select private.lesson_videos(p_course,p_lesson) $$;

revoke all on function private.retire_segment_video(), private.keep_segment_video(), private.lesson_video_editor(uuid,uuid), private.lesson_video_proof(text),
  private.segment_has_video(uuid), private.lesson_video_view(private.segment_videos) from public, anon, authenticated;
revoke all on function private.lesson_video_begin(uuid,uuid), public.lesson_video_begin(uuid,uuid), private.lesson_video_link(uuid,uuid), public.lesson_video_link(uuid,uuid),
  private.lesson_video_progress(), public.lesson_video_progress(), private.lesson_video_remove(uuid,uuid), public.lesson_video_remove(uuid,uuid),
  private.lesson_videos(uuid,uuid), public.lesson_videos(uuid,uuid) from public, anon;
grant execute on function private.lesson_video_begin(uuid,uuid), public.lesson_video_begin(uuid,uuid), private.lesson_video_link(uuid,uuid), public.lesson_video_link(uuid,uuid),
  private.lesson_video_progress(), public.lesson_video_progress(), private.lesson_video_remove(uuid,uuid), public.lesson_video_remove(uuid,uuid),
  private.lesson_videos(uuid,uuid), public.lesson_videos(uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
