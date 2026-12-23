-- DRAFT (claude/video-passes-v2). Not applied to any hosted database; the owner applies it on dev. docs/ai/VIDEO-PASSES.md.
--
-- Which lesson part plays which video of the video platform, and who may get a pass for it.
--   * private.segment_videos: one video id per lesson part. No client can read or write it.
--   * public.video_pass_subject: for the signed-in caller, the facts a pass is made from (profile id, display name, video id),
--     only when private.can_view_segment says they may watch that part (enrolled and active, or the course's staff). NULL: no video.
--   * public.set_segment_video: links or unlinks a video. service_role only: a teacher who could write any id here could get
--     passes for another teacher's video.
begin;
set local lock_timeout='10s';

create table private.segment_videos (
  segment_id uuid primary key references public.lesson_segments(id) on delete cascade,
  video_id text not null check (video_id ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  created_at timestamptz not null default clock_timestamp()
);
alter table private.segment_videos enable row level security;
revoke all on private.segment_videos from public, anon, authenticated;

create function private.video_pass_subject(p_course uuid, p_segment uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := (select private.current_app_user_id());
begin
  -- One answer for "no such part", "another course" and "not allowed", so nothing about other people's courses is learnt.
  if me is null or p_course is null or p_segment is null or private.can_view_segment(p_segment) is not true
     or not exists (select 1 from public.lesson_segments s join public.lessons l on l.id = s.lesson_id
                    join public.course_modules m on m.id = l.module_id where s.id = p_segment and m.course_id = p_course)
  then raise exception 'Video unavailable' using errcode = '42501'; end if;
  return (select jsonb_build_object('user_id', p.id, 'name', p.display_name, 'video_id', v.video_id)
          from private.segment_videos v join public.profiles p on p.id = me where v.segment_id = p_segment);
end $$;
revoke all on function private.video_pass_subject(uuid,uuid) from public, anon;
grant execute on function private.video_pass_subject(uuid,uuid) to authenticated;

create function public.video_pass_subject(p_course uuid, p_segment uuid) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.video_pass_subject(p_course, p_segment) $$;
revoke all on function public.video_pass_subject(uuid,uuid) from public, anon;
grant execute on function public.video_pass_subject(uuid,uuid) to authenticated;

create function private.set_segment_video(p_segment uuid, p_video text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_video is null then delete from private.segment_videos where segment_id = p_segment; return; end if;
  insert into private.segment_videos (segment_id, video_id) values (p_segment, p_video)
  on conflict (segment_id) do update set video_id = excluded.video_id, created_at = clock_timestamp();
end $$;
revoke all on function private.set_segment_video(uuid,text) from public, anon, authenticated;
grant execute on function private.set_segment_video(uuid,text) to service_role;

create function public.set_segment_video(p_segment uuid, p_video text) returns void
language sql security invoker set search_path='' as $$ select private.set_segment_video(p_segment, p_video) $$;
revoke all on function public.set_segment_video(uuid,text) from public, anon, authenticated;
grant execute on function public.set_segment_video(uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
