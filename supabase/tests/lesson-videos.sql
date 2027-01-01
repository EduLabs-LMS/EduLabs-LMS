-- A teacher's protected video in a lesson part (migration 20270101120000). Synthetic, rolled back.
begin;
create temp table lesson_video_results(name text primary key);
grant select,insert on lesson_video_results to authenticated,anon,service_role;
create function pg_temp.ok(value boolean,label text) returns void language plpgsql as $$ begin if value is distinct from true then raise exception 'FAILED %',label; end if;insert into pg_temp.lesson_video_results values(label); end $$;
create function pg_temp.denied(statement text,code text,label text) returns void language plpgsql as $$ declare caught text;begin begin execute statement;exception when others then get stacked diagnostics caught=returned_sqlstate;end;if caught is distinct from code then raise exception 'FAILED % expected % got %',label,code,caught;end if;insert into pg_temp.lesson_video_results values(label);end $$;
-- The caller, with or without the claim only the server can make.
create function pg_temp.claim(n integer,proof jsonb default null,age integer default 0) returns void language sql as $$select set_config('request.jwt.claims',(jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','iat',floor(extract(epoch from clock_timestamp()))::bigint-age,'sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))||case when proof is null then '{}'::jsonb else jsonb_build_object('lesson_video',proof) end)::text,true)::text::void$$;
create function pg_temp.c() returns uuid language sql as $$select current_setting('lv.course')::uuid$$;
create function pg_temp.p() returns uuid language sql as $$select current_setting('lv.part')::uuid$$;
create function pg_temp.link(job text,video text default 'v-abcdefghjk') returns jsonb language sql as $$select jsonb_build_object('kind','link','segment',pg_temp.p(),'video',video,'job',job,'filename','lecture.mp4')$$;
create function pg_temp.progress(job text,state text,playable boolean,more jsonb default '{}') returns jsonb language sql as $$select jsonb_build_object('kind','progress','video','v-abcdefghjk','job',job,'state',state,'playable',playable)||more$$;
create function pg_temp.publish() returns uuid language sql as $$select public.edit_learning_content(pg_temp.c(),'edit_segment',pg_temp.p(),null,(select updated_at from public.lesson_segments where id=pg_temp.p()),'{"title":"Part","description":"","status":"published"}')$$;
select set_config('lv.course',gen_random_uuid()::text,true),set_config('lv.offering',gen_random_uuid()::text,true);
insert into public.courses(id,organization_id,title,slug,status,created_by) values(pg_temp.c(),'20000000-0000-0000-0000-000000000001','Synthetic video','synthetic-lesson-video-'||gen_random_uuid(),'published','10000000-0000-0000-0000-000000000001');
insert into public.course_staff(course_id,user_id,role) values(pg_temp.c(),'10000000-0000-0000-0000-000000000002','instructor'),(pg_temp.c(),'10000000-0000-0000-0000-000000000004','assistant');
insert into public.course_offerings(id,course_id,name,status) values(current_setting('lv.offering')::uuid,pg_temp.c(),'Synthetic video run','active');
insert into public.enrollments(offering_id,user_id,status) values(current_setting('lv.offering')::uuid,'10000000-0000-0000-0000-000000000005','active');
set local role authenticated;
select pg_temp.claim(2);
select set_config('lv.module',public.edit_learning_content(pg_temp.c(),'create_module',null,null,null,'{"title":"Module"}')::text,true);
select set_config('lv.lesson',public.edit_learning_content(pg_temp.c(),'create_lesson',null,current_setting('lv.module')::uuid,null,'{"title":"Lesson"}')::text,true);
select set_config('lv.part',public.edit_learning_content(pg_temp.c(),'create_segment',null,current_setting('lv.lesson')::uuid,null,'{"title":"Part"}')::text,true);
select set_config('lv.other',public.edit_learning_content(pg_temp.c(),'create_segment',null,current_setting('lv.lesson')::uuid,null,'{"title":"Other part"}')::text,true);
select public.edit_learning_content(pg_temp.c(),'edit_lesson',current_setting('lv.lesson')::uuid,null,(select updated_at from public.lessons where id=current_setting('lv.lesson')::uuid),'{"title":"Lesson","description":"Overview","status":"published"}');

-- Who may upload.
select pg_temp.ok(public.lesson_video_begin(pg_temp.c(),pg_temp.p())='{"title":"Part","video":null}'::jsonb,'the instructor may start an upload');
select pg_temp.claim(1);select pg_temp.ok(public.lesson_video_begin(pg_temp.c(),pg_temp.p())->>'title'='Part','the space owner may start an upload');
select pg_temp.claim(4);select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','42501','an assistant who cannot edit the lesson cannot upload');
select pg_temp.ok(public.lesson_videos(pg_temp.c(),current_setting('lv.lesson')::uuid)='[]'::jsonb,'but sees the lesson''s videos');
select pg_temp.claim(5);select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','42501','a student cannot upload');
select pg_temp.denied($s$select public.lesson_videos(pg_temp.c(),current_setting('lv.lesson')::uuid)$s$,'42501','a student cannot read the editor''s states');
select pg_temp.claim(3);select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','42501','another teacher cannot upload');
select pg_temp.claim(2);select pg_temp.denied($s$select public.lesson_video_begin('30000000-0000-0000-0000-000000000002',pg_temp.p())$s$,'42501','the part must belong to the named course');

-- Nobody names a video: only the server's claim links one, for this part, by someone who may edit it, soon after it was made.
select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','42501','no claim, no link');
select pg_temp.claim(2,pg_temp.link('j-0000000001')||'{"segment":"50000000-0000-0000-0000-00000000ffff"}');select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','42501','a claim for another part links nothing');
select pg_temp.claim(2,pg_temp.link('j-0000000001'),120);select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','42501','an old claim links nothing');
select pg_temp.claim(2,pg_temp.progress('j-0000000001','ready',true));select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','42501','a claim made for a status links nothing');
select pg_temp.claim(3,pg_temp.link('j-0000000001'));select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','42501','another teacher''s claim links nothing here');
select pg_temp.claim(2,pg_temp.link('j-0000000001'));
select pg_temp.ok(public.lesson_video_link(pg_temp.c(),pg_temp.p())@>'{"state":"uploading","playable":false,"videoId":"v-abcdefghjk","jobId":"j-0000000001","filename":"lecture.mp4"}','the instructor''s upload is linked');
select pg_temp.denied('select * from private.segment_videos','42501','no client reads the table');
select pg_temp.claim(2,pg_temp.link('j-0000000009')||jsonb_build_object('segment',current_setting('lv.other')));
select pg_temp.denied($s$select public.lesson_video_link(pg_temp.c(),current_setting('lv.other')::uuid)$s$,'42501','one video never serves two parts');

-- The status flow, and when the part counts as having content.
select pg_temp.claim(2);
select pg_temp.denied('select pg_temp.publish()','23514','a part whose video is still uploading cannot be published');
select pg_temp.denied('select public.lesson_video_progress()','42501','a teacher cannot say a video is ready');
select pg_temp.claim(2,pg_temp.progress('j-0000000002','processing',false));select pg_temp.ok(not public.lesson_video_progress(),'news of another job changes nothing');
select pg_temp.claim(2,pg_temp.progress('j-0000000001','ready',false));select pg_temp.denied('select public.lesson_video_progress()','42501','ready but not playable is refused');
select pg_temp.claim(2,pg_temp.progress('j-0000000001','processing',false));select pg_temp.ok(public.lesson_video_progress(),'processing is recorded');
select pg_temp.claim(2);select pg_temp.ok(pg_temp.publish()=pg_temp.p(),'a part whose video is being prepared can be published');
select pg_temp.claim(5);
select pg_temp.ok(public.video_pass_subject(pg_temp.c(),pg_temp.p())@>'{"playable":false,"job_state":"processing"}','the student is told it is not ready');
select pg_temp.claim(5,pg_temp.progress('j-0000000001','ready',true,'{"key":"0123456789abcdef0123456789abcdef","seconds":90}'));
select pg_temp.ok(public.lesson_video_progress(),'a student''s request may carry the server''s news');
select pg_temp.ok(public.video_pass_subject(pg_temp.c(),pg_temp.p())@>'{"playable":true,"key_id":"0123456789abcdef0123456789abcdef","video_id":"v-abcdefghjk"}','the student may play it');
select pg_temp.claim(3);select pg_temp.denied('select public.video_pass_subject(pg_temp.c(),pg_temp.p())','42501','another teacher may not');
select pg_temp.claim(6);select pg_temp.denied('select public.video_pass_subject(pg_temp.c(),pg_temp.p())','42501','a student of another course may not');
reset role;
select pg_temp.ok((select seconds from private.video_durations where video_id='v-abcdefghjk')=90,'the length counts toward the plan');
set local role authenticated;

-- A replacement keeps the old media playing until the new one is ready, and a failed one leaves it alone.
select pg_temp.claim(2,pg_temp.link('j-0000000003'));
select pg_temp.ok(public.lesson_video_link(pg_temp.c(),pg_temp.p())@>'{"state":"uploading","playable":true}','a replacement leaves the old video playing');
select pg_temp.claim(5);select pg_temp.ok(public.video_pass_subject(pg_temp.c(),pg_temp.p())@>'{"playable":true,"key_id":"0123456789abcdef0123456789abcdef"}','with its own key');
select pg_temp.claim(2,pg_temp.progress('j-0000000003','failed',true,'{"failure":"file","key":"0123456789abcdef0123456789abcdef"}'));
select pg_temp.ok(public.lesson_video_progress(),'a failed replacement is recorded');
select pg_temp.ok(public.lesson_videos(pg_temp.c(),current_setting('lv.lesson')::uuid)->0@>'{"state":"failed","failure":"file","playable":true}','the teacher sees it failed and the old one still plays');

-- Removing.
select pg_temp.claim(4);select pg_temp.denied('select public.lesson_video_remove(pg_temp.c(),pg_temp.p())','42501','an assistant who cannot edit cannot remove');
select pg_temp.claim(2);select pg_temp.denied('select public.lesson_video_remove(pg_temp.c(),pg_temp.p())','23514','a published part is not left empty');
select public.edit_learning_content(pg_temp.c(),'edit_segment',pg_temp.p(),null,(select updated_at from public.lesson_segments where id=pg_temp.p()),'{"title":"Part","description":"Notes","status":"published"}');
select pg_temp.ok(public.lesson_video_remove(pg_temp.c(),pg_temp.p())->>'jobId'='j-0000000003','with notes it can be removed');
select pg_temp.ok(public.lesson_video_remove(pg_temp.c(),pg_temp.p()) is null,'removing twice is harmless');
select pg_temp.claim(5);select pg_temp.ok(public.video_pass_subject(pg_temp.c(),pg_temp.p()) is null,'nobody can play a removed video');
reset role;
select pg_temp.ok((select array_agg(video_id) from private.retired_videos)=array['v-abcdefghjk'],'the operator''s list has the removed video');
-- Linked again, then deleted with its part.
set local role authenticated;
select pg_temp.claim(2,pg_temp.link('j-0000000004')||jsonb_build_object('segment',current_setting('lv.other')));
select public.lesson_video_link(pg_temp.c(),current_setting('lv.other')::uuid);
reset role;
select pg_temp.ok(not exists(select 1 from private.retired_videos),'a video in use is not on the list');
set local role authenticated;
select pg_temp.claim(2);
select public.edit_learning_content(pg_temp.c(),'delete_segment',current_setting('lv.other')::uuid,null,(select updated_at from public.lesson_segments where id=current_setting('lv.other')::uuid),'{}');
reset role;
select pg_temp.ok((select job_id from private.retired_videos where video_id='v-abcdefghjk')='j-0000000004','a video deleted with its part is on the list');

-- An ordinary video on the part, a full plan, an archived course.
set local role authenticated;
select pg_temp.claim(2);
select public.edit_learning_content(pg_temp.c(),'edit_segment',pg_temp.p(),null,(select updated_at from public.lesson_segments where id=pg_temp.p()),'{"title":"Part","description":"Notes","status":"draft","video_url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"}');
select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','PT409','a part with a video link takes no upload');
select pg_temp.claim(2,pg_temp.link('j-0000000005'));select pg_temp.denied('select public.lesson_video_link(pg_temp.c(),pg_temp.p())','PT409','not even one started before the link');
select pg_temp.claim(2);
select public.edit_learning_content(pg_temp.c(),'edit_segment',pg_temp.p(),null,(select updated_at from public.lesson_segments where id=pg_temp.p()),'{"title":"Part","description":"Notes","status":"draft","video_url":""}');
reset role;
select public.set_organization_limit('20000000-0000-0000-0000-000000000001','video_seconds',0,true);
set local role authenticated;
select pg_temp.claim(2);select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','PT409','a full plan is refused before anything is uploaded');
reset role;
select public.set_organization_limit('20000000-0000-0000-0000-000000000001','video_seconds',null,null);
update public.courses set status='archived' where id=pg_temp.c();
set local role authenticated;
select pg_temp.claim(2);select pg_temp.denied('select public.lesson_video_begin(pg_temp.c(),pg_temp.p())','PT409','an archived course takes no upload');
reset role;
set local role anon;
select pg_temp.denied('select public.lesson_video_progress()','42501','anonymous is refused');
reset role;
select count(*) as lesson_video_tests from lesson_video_results;
rollback;
