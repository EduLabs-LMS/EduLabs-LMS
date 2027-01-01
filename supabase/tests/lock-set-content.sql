-- Disposable local PostgreSQL only; every change rolls back. Migration 20261219120000_content_locks.sql (FIX_LIST A0-05, A2a-07, A2a-08, A2a-09, A2b-01; track 5, part D2).
-- Pins the lock statements of the five functions it changes, in the order they appear in each body (comments left out), and the md5 of each definition, so they cannot
-- drift back; checks that nobody gained a grant; and runs the changed paths once as the real callers (creates, reorders, a move, deletes, saves, the refusals and their
-- words, a student's progress save, a classification). The waits themselves (two sessions) are in scripts/content-locks-concurrency.cjs. The pinned lists are the whole truth
-- of what each function locks: a change to one is a change to this file in the same commit.
begin;
create temp table lc_results(name text primary key);
grant select,insert on lc_results to authenticated,anon;
create function pg_temp.ok(v boolean,label text) returns void language plpgsql as $$begin if v is distinct from true then raise exception 'FAILED %',label; end if; insert into pg_temp.lc_results values(label); end$$;
create function pg_temp.denied(sql text,expected text,label text) returns void language plpgsql as $$declare c text;m text;begin begin execute sql;exception when others then get stacked diagnostics c=returned_sqlstate,m=message_text; end;
 if c||' '||m is distinct from expected then raise exception 'FAILED % expected "%" got "%"',label,expected,c||' '||m; end if; insert into pg_temp.lc_results values(label); end$$;
create function pg_temp.claim(n integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('iss','https://gmvouqgjbtbkbhrdruzu.supabase.co/auth/v1','aud','authenticated','role','authenticated','sub','10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::text,true)::void$$;
-- The row-lock statements of a function body, in order, comments removed: for no key update | for update | for key share | for share (with of / nowait / skip locked).
create function pg_temp.locks(fn text) returns text language sql security definer as $$
 select coalesce(string_agg(lower(m[1])||coalesce(lower(m[2]),'')||coalesce(lower(m[4]),''),' | '),'(none)') from pg_proc p,
  regexp_matches(regexp_replace(p.prosrc,'--[^\n]*','','g'),'\mfor (no key update|key share|update|share)\M( of [a-z_]+(, ?[a-z_]+)*)?( nowait| skip locked)?','gi') m where p.oid=('private.'||fn)::regprocedure$$;
create function pg_temp.src(fn text) returns text language sql security definer as $$select regexp_replace(prosrc,'--[^\n]*','','g') from pg_proc where oid=('private.'||fn)::regprocedure$$;
-- Track 6 (A0-06) adds lock_timeout = 3 s to these five with an alter function, not a body rewrite. pg_temp.md5 is the definition WITHOUT that one SET line: it must still be the md5 that part D2
-- pinned (so D2's bodies are untouched); pg_temp.md5full is the whole definition as it is now, with the SET line (pg_get_functiondef prints every SET clause).
create function pg_temp.md5(fn text) returns text language sql security definer as $$select md5(replace(replace(pg_get_functiondef(oid),chr(13),''),E'\n SET lock_timeout TO ''3s''','')) from pg_proc where oid=('private.'||fn)::regprocedure$$;
create function pg_temp.md5full(fn text) returns text language sql security definer as $$select md5(replace(pg_get_functiondef(oid),chr(13),'')) from pg_proc where oid=('private.'||fn)::regprocedure$$;

-- ===== 1. The lock statements of the five functions, pinned =====
-- edit_learning_content, in body order: delete_segment (course NO KEY UPDATE, then the part FOR UPDATE), edit_module_details (the course FOR SHARE only for a title change, then
-- the chapter), set_lesson_cover (the lesson), create_module / reorder_modules (the course), create_lesson / reorder_lessons (the course FOR SHARE, then the chapter),
-- create_segment / reorder_segments (the lesson), the reorder loop (each row), a title change of a chapter or lesson (the course FOR SHARE), the updated_at check (the row).
select pg_temp.ok(pg_temp.locks('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)')='no key update | update of s | share | no key update | no key update of l | no key update | share | no key update | no key update of l | no key update | share | no key update','edit_learning_content: twelve lock statements in the pinned order');
select pg_temp.ok(pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') !~* 'courses[^;]*for update','edit_learning_content: no course FOR UPDATE is left');
select pg_temp.ok(pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') !~* 'for update(?! of s\M)','edit_learning_content: no FOR UPDATE is left except the part of a delete_segment');
select pg_temp.ok((select position('if not private.can_edit_course(p_course_id) then raise exception ''Content editing denied''' in s)>0 and position('for no key update' in s)>position('Content editing denied' in s) and position('for share' in s)>position('Content editing denied' in s) from (select pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_learning_content: the caller is checked before the first lock (A2a-07)');
select pg_temp.ok((select position('perform 1 from public.courses c where c.id=p_course_id for no key update;' in s)>0 and position('Course archived' in substr(s,position('perform 1 from public.courses c where c.id=p_course_id for no key update;' in s)))>0 from (select pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_learning_content: delete_segment locks the course before it reads the archived status');
-- A2a-06 (track H): the new refusal at the top of the function is a plain read: after the caller and input checks, before any lock, and the lock list above does not move.
select pg_temp.ok((select position('Invalid content' in s)<position('Course archived' in s) and position('Course archived' in s)<position('for no key update' in s) and position('Course archived' in s)<position('for share' in s) and substr(s,position('Content editing denied' in s),position('Course archived' in s)-position('Content editing denied' in s)) !~* 'for (share|update|no key update|key share)' from (select pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_learning_content: the archived refusal at the top takes no lock');
select pg_temp.ok((select position('perform 1 from public.courses c where c.id=p_course_id for share;
   perform 1 from public.course_modules m where m.id=parent' in s)>0 and position('perform 1 from public.lessons l join public.course_modules m on m.id=l.module_id where l.id=parent and m.course_id=p_course_id for no key update of l;' in s)>0 from (select pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_learning_content: a new or reordered lesson locks the course FOR SHARE then its chapter; a part locks its lesson (A2a-09)');
select pg_temp.ok((select position('for no key update'',tbl,parent_col) into stamp using (item->>''id'')::uuid,parent' in s)>0 and position('for no key update'',tbl,parent_col) into stamp using p_id,parent' in s)>position('into cur using p_id,parent' in s) from (select pg_temp.src('edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_learning_content: every updated_at check locks its row, after the title check');
-- edit_course_structure: the course FOR NO KEY UPDATE after the caller check, the row locks as before, the target chapter of a move.
select pg_temp.ok(pg_temp.locks('edit_course_structure(uuid,text,uuid,uuid,timestamptz,jsonb)')='no key update | update | update of l | no key update | update | update','edit_course_structure: the course NO KEY UPDATE, the rows as before, the target chapter of a move NO KEY UPDATE');
select pg_temp.ok((select position('can_edit_course(p_course_id)' in s)<position('for no key update' in s) from (select pg_temp.src('edit_course_structure(uuid,text,uuid,uuid,timestamptz,jsonb)') s) q),'edit_course_structure: still checks the caller before it locks');
select pg_temp.ok(pg_temp.locks('close_chapter_gaps(uuid)')='no key update','close_chapter_gaps: the course FOR NO KEY UPDATE, the mode edit_course_structure holds');
select pg_temp.ok(pg_temp.locks('save_segment_progress(uuid,uuid,integer,boolean,bigint)')='key share | share | update','save_segment_progress: the part FOR KEY SHARE (A2a-08), the enrollment FOR SHARE and the progress row FOR UPDATE as before');
select pg_temp.ok(pg_temp.locks('academic_command(text,uuid,uuid,bigint,jsonb)')='update | share | share nowait | update | share nowait | update | update','academic_command: the same seven lock statements');
select pg_temp.ok((select position('if p_action<>''course.assign'' then perform 1 from public.organizations where id=p_organization_id for update; end if;' in s)>0 and position('select * into c from public.courses where id=p_entity_id and organization_id=p_organization_id for update;' in s)>0 from (select pg_temp.src('academic_command(text,uuid,uuid,bigint,jsonb)') s) q),'academic_command: course.assign takes the course and not the space (A2b-01); every other action takes the space');
-- The definitions, as a whole.
select pg_temp.ok((select md5(replace(replace(replace(pg_get_functiondef(oid),chr(13),''),E'\n SET lock_timeout TO ''3s''',''),' and not private.segment_has_video(p_id)','')) from pg_proc where oid='private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)'::regprocedure)='7bbe1147cafd5915a12e6c4dba425204','edit_learning_content: definition md5 without the lock_timeout line and without the one condition lesson videos add to publishing a part (20270101120000); otherwise as track H left it (A2a-06 and A2a-10; the part D2 pin was 59b8cb52bf7245f45f2f7323e3ef3911)');
select pg_temp.ok(pg_temp.md5('edit_course_structure(uuid,text,uuid,uuid,timestamptz,jsonb)')='fae573fed623915359d67286d7c35450','edit_course_structure: definition md5 without the lock_timeout line (the pin of part D2, unchanged)');
select pg_temp.ok(pg_temp.md5('close_chapter_gaps(uuid)')='5e38f13d673c8169dbad96b12b90b1bb','close_chapter_gaps: definition md5 without the lock_timeout line (the pin of part D2, unchanged)');
select pg_temp.ok(pg_temp.md5('save_segment_progress(uuid,uuid,integer,boolean,bigint)')='7383fff2696cd03879003b555da1c0cc','save_segment_progress: definition md5 without the lock_timeout line (the pin of part D2, unchanged)');
select pg_temp.ok(pg_temp.md5('academic_command(text,uuid,uuid,bigint,jsonb)')='dde4c7b63fd489b361b24da633d3a42c','academic_command: definition md5 without the lock_timeout line (the pin of part D2, unchanged)');
-- Track 6: the whole definition as it is now (with lock_timeout = 3 s), pinned.
select pg_temp.ok((select md5(replace(replace(pg_get_functiondef(oid),chr(13),''),' and not private.segment_has_video(p_id)','')) from pg_proc where oid='private.edit_learning_content(uuid,text,uuid,uuid,timestamptz,jsonb)'::regprocedure)='24fa9217a78e6c9f1e2158d60ed7e8ea','edit_learning_content: definition md5 with lock_timeout 3s (moved by track H; track 6 pin was 538e49f8a5ef82fe04528a3b1234ab81)');
select pg_temp.ok(pg_temp.md5full('edit_course_structure(uuid,text,uuid,uuid,timestamptz,jsonb)')='ff4ec7ab896a5af6e4de35e6d3cb7c44','edit_course_structure: definition md5 with lock_timeout 3s (track 6)');
select pg_temp.ok(pg_temp.md5full('close_chapter_gaps(uuid)')='43e824deb1bc08263b65445e1bb36be1','close_chapter_gaps: definition md5 with lock_timeout 3s (track 6)');
select pg_temp.ok(pg_temp.md5full('save_segment_progress(uuid,uuid,integer,boolean,bigint)')='48777c7f569ab5583dc1009a911623e4','save_segment_progress: definition md5 with lock_timeout 3s (track 6)');
select pg_temp.ok(pg_temp.md5full('academic_command(text,uuid,uuid,bigint,jsonb)')='3e135bd890484f5caddbaeb86f017113','academic_command: definition md5 with lock_timeout 3s (track 6)');
-- Grants are exactly what they were; nothing new is executable by anyone.
select pg_temp.ok((select string_agg(p.proname||' '||coalesce(p.proacl::text,'default'),'; ' order by p.proname) from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('edit_learning_content','edit_course_structure','close_chapter_gaps','save_segment_progress','academic_command'))
 ='academic_command {postgres=X/postgres,authenticated=X/postgres}; close_chapter_gaps {postgres=X/postgres}; edit_course_structure {postgres=X/postgres,authenticated=X/postgres}; edit_learning_content {postgres=X/postgres,authenticated=X/postgres}; save_segment_progress {postgres=X/postgres,authenticated=X/postgres}','the five grants are unchanged');
select pg_temp.ok((select bool_and(p.prosecdef and p.proconfig=array['search_path=""','lock_timeout=3s']) from pg_proc p where p.pronamespace='private'::regnamespace and p.proname in ('edit_learning_content','edit_course_structure','close_chapter_gaps','save_segment_progress','academic_command')),'all five are security definer with search_path empty and (track 6, A0-06) lock_timeout 3s');
-- Track 6: the lock_timeout part D2 left to group 6 is on the five, and on the four exam functions A6a-12 names (exam_save, exam_lifecycle, exam_set_window, exam_work).
select pg_temp.ok((select count(*)=9 from pg_proc p where p.pronamespace='private'::regnamespace and p.proconfig=array['search_path=""','lock_timeout=3s'] and p.proname in ('edit_learning_content','edit_course_structure','close_chapter_gaps','save_segment_progress','academic_command','exam_save','exam_lifecycle','exam_set_window','exam_work')),'lock_timeout 3s is on the five content functions and on the four exam functions of A6a-12');

-- ===== 2. The changed paths, as the real callers =====
select set_config('lc.course',gen_random_uuid()::text,true);
select set_config('lc.offering',gen_random_uuid()::text,true);
insert into public.courses(id,organization_id,title,slug,status,created_by) values(current_setting('lc.course')::uuid,'20000000-0000-0000-0000-000000000001','Synthetic content locks','synthetic-'||gen_random_uuid(),'published','10000000-0000-0000-0000-000000000001');
insert into public.course_staff(course_id,user_id,role) values(current_setting('lc.course')::uuid,'10000000-0000-0000-0000-000000000002','instructor');
insert into public.course_offerings(id,course_id,name,status) values(current_setting('lc.offering')::uuid,current_setting('lc.course')::uuid,'Synthetic content lock run','active');
insert into public.enrollments(offering_id,user_id,status) values(current_setting('lc.offering')::uuid,'10000000-0000-0000-0000-000000000005','active');
set local role authenticated;
select pg_temp.claim(2);
select set_config('lc.m1',public.edit_learning_content(current_setting('lc.course')::uuid,'create_module',null,null,null,'{"title":"Chapter one"}')::text,true);
select set_config('lc.m2',public.edit_learning_content(current_setting('lc.course')::uuid,'create_module',null,null,null,'{"title":"Chapter two"}')::text,true);
select pg_temp.ok((select array_agg(position order by position)=array[0,1] from public.course_modules where course_id=current_setting('lc.course')::uuid),'two new chapters take positions 0 and 1');
select set_config('lc.l1',public.edit_learning_content(current_setting('lc.course')::uuid,'create_lesson',null,current_setting('lc.m1')::uuid,null,'{"title":"Lesson one"}')::text,true);
select set_config('lc.l2',public.edit_learning_content(current_setting('lc.course')::uuid,'create_lesson',null,current_setting('lc.m1')::uuid,null,'{"title":"Lesson two"}')::text,true);
select set_config('lc.l3',public.edit_learning_content(current_setting('lc.course')::uuid,'create_lesson',null,current_setting('lc.m2')::uuid,null,'{"title":"Lesson three"}')::text,true);
select pg_temp.ok((select array_agg(position order by position)=array[0,1] from public.lessons where module_id=current_setting('lc.m1')::uuid),'two new lessons take positions 0 and 1');
select set_config('lc.s1',public.edit_learning_content(current_setting('lc.course')::uuid,'create_segment',null,current_setting('lc.l1')::uuid,null,'{"title":"Part one"}')::text,true);
select set_config('lc.s2',public.edit_learning_content(current_setting('lc.course')::uuid,'create_segment',null,current_setting('lc.l1')::uuid,null,'{"title":"Part two"}')::text,true);
select pg_temp.ok((select array_agg(position order by position)=array[0,1] from public.lesson_segments where lesson_id=current_setting('lc.l1')::uuid),'two new parts take positions 0 and 1');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'create_lesson',null,%L,null,'{"title":"x"}')$q$,current_setting('lc.course'),gen_random_uuid()),'42501 Module unavailable','a new lesson in a chapter that is not there: the same refusal');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'create_segment',null,%L,null,'{"title":"x"}')$q$,current_setting('lc.course'),gen_random_uuid()),'42501 Lesson unavailable','a new part in a lesson that is not there: the same refusal');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'reorder_lessons',null,%L,null,'{"items":[]}')$q$,current_setting('lc.course'),current_setting('lc.m2')),'PT409 Order changed. Reload.','a reorder that lists too few lessons: stale');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'frobnicate',null,null,null,'{}')$q$,current_setting('lc.course')),'23514 Unknown content action','an unknown action: the same refusal');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'create_module',null,null,null,'[]')$q$,current_setting('lc.course')),'23514 Invalid content','a body that is not an object: the same refusal');
-- reorders
select public.edit_learning_content(current_setting('lc.course')::uuid,'reorder_lessons',null,current_setting('lc.m1')::uuid,null,jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at) order by position desc) from public.lessons where module_id=current_setting('lc.m1')::uuid)));
select pg_temp.ok((select position=0 from public.lessons where id=current_setting('lc.l2')::uuid),'a lesson reorder is stored');
select public.edit_learning_content(current_setting('lc.course')::uuid,'reorder_segments',null,current_setting('lc.l1')::uuid,null,jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at) order by position desc) from public.lesson_segments where lesson_id=current_setting('lc.l1')::uuid)));
select pg_temp.ok((select position=0 from public.lesson_segments where id=current_setting('lc.s2')::uuid),'a part reorder is stored');
select public.edit_learning_content(current_setting('lc.course')::uuid,'reorder_modules',null,null,null,jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at) order by position desc) from public.course_modules where course_id=current_setting('lc.course')::uuid)));
select pg_temp.ok((select position=0 from public.course_modules where id=current_setting('lc.m2')::uuid),'a chapter reorder is stored');
-- saves: the lesson title and notes, a part, a block, a chapter, the same stale refusal
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_lesson',current_setting('lc.l1')::uuid,null,(select updated_at from public.lessons where id=current_setting('lc.l1')::uuid),'{"title":"Lesson one renamed","description":"Overview","status":"draft"}');
select pg_temp.ok((select title='Lesson one renamed' and description='Overview' from public.lessons where id=current_setting('lc.l1')::uuid),'a lesson title and notes are saved (the title takes the course FOR SHARE first)');
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_lesson',current_setting('lc.l1')::uuid,null,(select updated_at from public.lessons where id=current_setting('lc.l1')::uuid),'{"title":"Lesson one renamed","description":"Overview 2","status":"draft"}');
select pg_temp.ok((select description='Overview 2' from public.lessons where id=current_setting('lc.l1')::uuid),'the same title: only the row is locked');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'edit_lesson',%L,null,%L,'{"title":"x","description":"","status":"draft"}')$q$,current_setting('lc.course'),current_setting('lc.l1'),'2020-01-01T00:00:00Z'),'PT409 Content changed. Reload.','a stale lesson save is refused with the same words');
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_module',current_setting('lc.m1')::uuid,null,(select updated_at from public.course_modules where id=current_setting('lc.m1')::uuid),'{"title":"Chapter one renamed","description":"d"}');
select pg_temp.ok((select title='Chapter one renamed' from public.course_modules where id=current_setting('lc.m1')::uuid),'a chapter save is stored');
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_segment',current_setting('lc.s1')::uuid,null,(select updated_at from public.lesson_segments where id=current_setting('lc.s1')::uuid),'{"title":"Part one","description":"Notes","status":"published"}');
select pg_temp.ok((select status='published' from public.lesson_segments where id=current_setting('lc.s1')::uuid),'a part save is stored');
reset role;
insert into public.lesson_blocks(id,lesson_id,block_type,position,content) values('f0000000-0000-0000-0000-0000000000b1',current_setting('lc.l1')::uuid,'text',0,'{"text":"one"}');
set local role authenticated; select pg_temp.claim(2);
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_block','f0000000-0000-0000-0000-0000000000b1',null,(select updated_at from public.lesson_blocks where id='f0000000-0000-0000-0000-0000000000b1'),'{"text":"two"}');
select pg_temp.ok((select content->>'text'='two' from public.lesson_blocks where id='f0000000-0000-0000-0000-0000000000b1'),'a block save is stored');
-- structure: publish, move into a chapter, a delete of a part with no progress
select public.edit_course_structure(current_setting('lc.course')::uuid,'publish_lesson',current_setting('lc.l3')::uuid,null,(select updated_at from public.lessons where id=current_setting('lc.l3')::uuid),'{}');
select pg_temp.ok((select status='published' from public.lessons where id=current_setting('lc.l3')::uuid),'edit_course_structure: publish_lesson still works');
select public.edit_course_structure(current_setting('lc.course')::uuid,'move_lesson',current_setting('lc.l3')::uuid,current_setting('lc.m1')::uuid,(select updated_at from public.lessons where id=current_setting('lc.l3')::uuid),
 jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at) order by position) from (select id,updated_at,position from public.lessons where module_id=current_setting('lc.m1')::uuid union all select id,updated_at,99 from public.lessons where id=current_setting('lc.l3')::uuid) x)));
select pg_temp.ok((select module_id=current_setting('lc.m1')::uuid and position=2 from public.lessons where id=current_setting('lc.l3')::uuid),'edit_course_structure: move_lesson locks the target chapter and moves');
select pg_temp.denied(format($q$select public.edit_course_structure(%L,'move_lesson',%L,%L,%L,'{}')$q$,current_setting('lc.course'),current_setting('lc.l1'),gen_random_uuid(),(select updated_at from public.lessons where id=current_setting('lc.l1')::uuid)),'42501 Module unavailable','a move into a chapter that is not there: the same refusal');
select public.edit_learning_content(current_setting('lc.course')::uuid,'delete_segment',current_setting('lc.s2')::uuid,null,(select updated_at from public.lesson_segments where id=current_setting('lc.s2')::uuid),'{}');
select pg_temp.ok(not exists(select 1 from public.lesson_segments where id=current_setting('lc.s2')::uuid),'delete_segment: a part with no progress is deleted');
-- a chapter delete closes the gap (close_chapter_gaps)
select public.edit_course_structure(current_setting('lc.course')::uuid,'delete_chapter',current_setting('lc.m2')::uuid,null,(select updated_at from public.course_modules where id=current_setting('lc.m2')::uuid),'{"items":[]}');
select pg_temp.ok((select array_agg(position)=array[0] from public.course_modules where course_id=current_setting('lc.course')::uuid),'delete_chapter: the gap closes');
-- A2a-07: a student and a stranger are refused, with the same words, and take no lock to be refused
select pg_temp.claim(5);
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'edit_block',%L,null,now(),'{"text":"x"}')$q$,current_setting('lc.course'),'f0000000-0000-0000-0000-0000000000b1'),'42501 Content editing denied','a student is refused before any lock');
select pg_temp.denied(format($q$select public.edit_learning_content(%L,'create_module',null,null,null,'{"title":"x"}')$q$,gen_random_uuid()),'42501 Content editing denied','a course that is not there: the same refusal');
-- A2a-08: a student's progress save, with the part FOR KEY SHARE
select pg_temp.claim(2);
select public.edit_learning_content(current_setting('lc.course')::uuid,'edit_lesson',current_setting('lc.l1')::uuid,null,(select updated_at from public.lessons where id=current_setting('lc.l1')::uuid),'{"title":"Lesson one renamed","description":"Overview 2","status":"published"}');
select pg_temp.claim(5);
select pg_temp.ok((public.save_segment_progress(current_setting('lc.offering')::uuid,current_setting('lc.s1')::uuid,12,false,0)->>'revision')::int=1,'a student saves progress in a published part');
select pg_temp.denied(format($q$select public.save_segment_progress(%L,%L,13,false,0)$q$,current_setting('lc.offering'),current_setting('lc.s1')),'PT409 Progress changed. Reload.','a stale progress revision: the same refusal');
select pg_temp.denied(format($q$select public.save_segment_progress(%L,%L,13,false,0)$q$,current_setting('lc.offering'),gen_random_uuid()),'42501 Lesson access denied','a part that is not there: the same refusal');
-- A2b-01: a classification of the course, with no space lock
select pg_temp.claim(2);
select pg_temp.ok((public.academic_command('course.assign','20000000-0000-0000-0000-000000000001',current_setting('lc.course')::uuid,0,'{"stageIds":[]}')->>'revision')::int=0,'course.assign with no stages: the same answer');
select pg_temp.denied(format($q$select public.academic_command('course.assign','20000000-0000-0000-0000-000000000001',%L,5,'{"stageIds":[]}')$q$,current_setting('lc.course')),'PT409 Classification changed; reload','a stale classification: the same refusal');
select pg_temp.claim(5);
select pg_temp.denied(format($q$select public.academic_command('course.assign','20000000-0000-0000-0000-000000000001',%L,0,'{"stageIds":[]}')$q$,current_setting('lc.course')),'42501 Academic access denied','a student cannot classify a course');

select count(*)::integer lock_set_content_tests from lc_results;
rollback;
