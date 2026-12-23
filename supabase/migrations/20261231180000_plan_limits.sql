-- DRAFT (claude/plan-limits-v1). Not applied to any hosted database; the owner applies it on dev. docs/ai/PLAN-LIMITS.md.
--
-- MT's rule: a teacher sees their plan and every limit whose overuse costs EduLabs money, plus caps such as a student count.
-- No payments.
--   * private.plans / plan_limits: named plans and their limits. private.organization_plans: the plan of one teaching space.
--     private.organization_limits: an exception for one space. No plan, no limit: nothing changes for a space until it is given one.
--   * Metrics: active_students, storage_bytes, video_seconds (stored video), live_class_seconds (per calendar month, Cairo).
--   * A limit is hard (the write that would pass it is refused, PT409 with {"reason":"plan_limit","metric":...}) or not (shown only).
--   * public.plan_usage(space): the read for the Settings screen, for the space's owner, admins and teachers.
--   * upsert_plan, set_organization_plan, set_organization_limit, set_video_duration: service_role only.
begin;
set local lock_timeout='10s';

-- ---------------------------------------------------------------------------------------
-- 1. Tables. Private: only the functions below read and write them.
-- ---------------------------------------------------------------------------------------
create table private.plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z][a-z0-9_-]{0,39}$'),
  name text not null check (length(btrim(name)) between 1 and 80)
);
create table private.plan_limits (
  plan_id uuid not null references private.plans(id) on delete cascade,
  metric text not null check (metric in ('active_students','storage_bytes','video_seconds','live_class_seconds')),
  limit_value bigint check (limit_value >= 0),
  hard boolean not null default true,
  primary key (plan_id, metric)
);
create table private.organization_plans (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  plan_id uuid not null references private.plans(id) on delete restrict,
  assigned_at timestamptz not null default clock_timestamp()
);
create table private.organization_limits (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  metric text not null check (metric in ('active_students','storage_bytes','video_seconds','live_class_seconds')),
  limit_value bigint check (limit_value >= 0), -- null: unlimited for this space
  hard boolean not null,
  primary key (organization_id, metric)
);
-- The length of a video of the video platform, told by the operator (the database cannot read it).
create table private.video_durations (
  video_id text primary key check (video_id ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  seconds integer not null check (seconds between 1 and 86400)
);
-- The live class counter: one row per class opened. It stays when the Session is deleted, so deleting does not give time back.
create table private.live_class_usage (
  session_id uuid primary key, -- no foreign key, on purpose
  organization_id uuid not null references public.organizations(id) on delete cascade,
  month date not null,
  seconds integer not null check (seconds > 0)
);
create index live_class_usage_month on private.live_class_usage(organization_id, month);
alter table private.plans enable row level security;
alter table private.plan_limits enable row level security;
alter table private.organization_plans enable row level security;
alter table private.organization_limits enable row level security;
alter table private.video_durations enable row level security;
alter table private.live_class_usage enable row level security;
revoke all on private.plans, private.plan_limits, private.organization_plans, private.organization_limits,
  private.video_durations, private.live_class_usage from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------
-- 2. Counting. Stock metrics are counted from the rows themselves, so they cannot drift.
-- ---------------------------------------------------------------------------------------
create function private.course_space(p_course uuid) returns uuid language sql stable security definer set search_path='' as $$
  select c.organization_id from public.courses c where c.id = p_course $$;
create function private.offering_space(p_offering uuid) returns uuid language sql stable security definer set search_path='' as $$
  select c.organization_id from public.course_offerings o join public.courses c on c.id = o.course_id where o.id = p_offering $$;
create function private.segment_space(p_segment uuid) returns uuid language sql stable security definer set search_path='' as $$
  select c.organization_id from public.lesson_segments s join public.lessons l on l.id = s.lesson_id
  join public.course_modules m on m.id = l.module_id join public.courses c on c.id = m.course_id where s.id = p_segment $$;

create function private.cairo_month(p_at timestamptz) returns date language sql stable set search_path='' as $$
  select date_trunc('month', p_at at time zone 'Africa/Cairo')::date $$;

create function private.plan_used(p_org uuid, p_metric text, p_month date default null) returns bigint
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_metric = 'active_students' then
    return (select count(distinct e.user_id) from public.enrollments e
            join public.course_offerings o on o.id = e.offering_id join public.courses c on c.id = o.course_id
            where c.organization_id = p_org and e.status = 'active' and (e.expires_at is null or e.expires_at > now()));
  elsif p_metric = 'storage_bytes' then
    return (select coalesce(sum(f.bytes), 0) from (
      select m.size_bytes bytes from public.media_assets m where m.organization_id = p_org and m.status in ('pending','ready')
      union all
      select u.size_bytes from private.homework_uploads u join public.homework_assignments h on h.id = u.assignment_id
        join public.courses c on c.id = h.course_id where c.organization_id = p_org and u.status in ('pending','ready')
      union all
      select u.size_bytes from private.exam_uploads u join private.exams x on x.id = u.exam_id
        join public.courses c on c.id = x.course_id where c.organization_id = p_org and u.status in ('pending','ready')) f);
  elsif p_metric = 'video_seconds' then
    return (select coalesce(sum(d.seconds), 0) from private.video_durations d
            where exists (select 1 from private.segment_videos v where v.video_id = d.video_id and private.segment_space(v.segment_id) = p_org));
  elsif p_metric = 'live_class_seconds' then
    return (select coalesce(sum(u.seconds), 0) from private.live_class_usage u
            where u.organization_id = p_org and u.month = coalesce(p_month, private.cairo_month(now())));
  end if;
  raise exception 'Unknown metric' using errcode = '23514';
end $$;

-- The limit in force: the space's exception if it has one, else its plan's. No row, or a null value: unlimited.
create function private.plan_limit(p_org uuid, p_metric text, out limit_value bigint, out hard boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  select o.limit_value, o.hard into limit_value, hard from private.organization_limits o where o.organization_id = p_org and o.metric = p_metric;
  if found then return; end if;
  select l.limit_value, l.hard into limit_value, hard from private.organization_plans a join private.plan_limits l on l.plan_id = a.plan_id
  where a.organization_id = p_org and l.metric = p_metric;
end $$;

-- ---------------------------------------------------------------------------------------
-- 3. Hard caps, as triggers: every way of writing is covered, and a space without a hard limit pays one index lookup.
-- ---------------------------------------------------------------------------------------
-- The write adds p_add to what is used now (what is used does not yet include it). One writer at a time per space and metric.
create function private.plan_check(p_org uuid, p_metric text, p_add bigint, p_month date default null) returns void
language plpgsql volatile security definer set search_path='' as $$
declare l record;
begin
  if p_org is null then return; end if;
  select * into l from private.plan_limit(p_org, p_metric);
  if l.limit_value is null or not l.hard then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:' || p_org::text || ':' || p_metric, 0));
  if private.plan_used(p_org, p_metric, p_month) + p_add > l.limit_value then
    raise exception '%', case p_metric when 'active_students' then 'The student limit of this plan is reached.'
      when 'storage_bytes' then 'The storage limit of this plan is reached.' when 'video_seconds' then 'The video hours limit of this plan is reached.'
      else 'The live class hours of this plan are used up for this month.' end using errcode = 'PT409',
      detail = jsonb_build_object('reason', 'plan_limit', 'metric', p_metric)::text;
  end if;
end $$;

create function private.plan_guard_enrollment() returns trigger language plpgsql security definer set search_path='' as $$
declare org uuid;
begin
  if new.status <> 'active' or (new.expires_at is not null and new.expires_at <= now()) then return new; end if;
  org := private.offering_space(new.offering_id);
  -- Already counted: this row was, or the student has another current enrollment in the space.
  if tg_op = 'UPDATE' and old.status = 'active' and (old.expires_at is null or old.expires_at > now())
     and old.user_id = new.user_id and private.offering_space(old.offering_id) = org then return new; end if;
  if exists (select 1 from public.enrollments e join public.course_offerings o on o.id = e.offering_id join public.courses c on c.id = o.course_id
             where c.organization_id = org and e.user_id = new.user_id and e.id <> new.id and e.status = 'active'
               and (e.expires_at is null or e.expires_at > now())) then return new; end if;
  perform private.plan_check(org, 'active_students', 1);
  return new;
end $$;
create trigger plan_guard_enrollment before insert or update of status, expires_at, offering_id, user_id on public.enrollments
  for each row execute function private.plan_guard_enrollment();

-- Files: a new upload is refused when the space is full, and a size that would pass the limit is refused when it becomes known.
create function private.plan_guard_file() returns trigger language plpgsql security definer set search_path='' as $$
declare org uuid; added bigint;
begin
  if new.status not in ('pending','ready') then return new; end if;
  added := coalesce(new.size_bytes, 0);
  if tg_op = 'UPDATE' then
    if old.status in ('pending','ready') then added := added - coalesce(old.size_bytes, 0); end if;
    if added <= 0 then return new; end if;
  end if;
  if tg_table_name = 'media_assets' then org := new.organization_id;
  elsif tg_table_name = 'homework_uploads' then
    select private.course_space(h.course_id) into org from public.homework_assignments h where h.id = new.assignment_id;
  else
    select private.course_space(x.course_id) into org from private.exams x where x.id = new.exam_id;
  end if;
  -- A new row of unknown size still needs one free byte: a full space takes no more uploads.
  perform private.plan_check(org, 'storage_bytes', greatest(added, case when tg_op = 'INSERT' then 1 else 0 end));
  return new;
end $$;
create trigger plan_guard_file before insert or update of status, size_bytes on public.media_assets for each row execute function private.plan_guard_file();
create trigger plan_guard_file before insert or update of status, size_bytes on private.homework_uploads for each row execute function private.plan_guard_file();
create trigger plan_guard_file before insert or update of status, size_bytes on private.exam_uploads for each row execute function private.plan_guard_file();

-- Video: only a link to a video new to the space is refused. A real length is always recorded, even past the limit, so use
-- is never under-counted. A video whose length is not yet known needs at least one free second.
create function private.plan_guard_video_link() returns trigger language plpgsql security definer set search_path='' as $$
declare org uuid := private.segment_space(new.segment_id); length_ integer;
begin
  select d.seconds into length_ from private.video_durations d where d.video_id = new.video_id;
  if exists (select 1 from private.segment_videos v where v.video_id = new.video_id and private.segment_space(v.segment_id) = org) then return new; end if;
  perform private.plan_check(org, 'video_seconds', coalesce(length_, 1));
  return new;
end $$;
create trigger plan_guard_video_link before insert or update of video_id, segment_id on private.segment_videos
  for each row execute function private.plan_guard_video_link();
-- Live classes: counted and capped when a class is opened, by the Session's planned length. A class already open is never cut off.
create function private.plan_count_live_class() returns trigger language plpgsql security definer set search_path='' as $$
declare org uuid; length_ integer; month_ date := private.cairo_month(new.started_at);
begin
  select private.offering_space(g.offering_id), ceil(extract(epoch from (s.ends_at - s.starts_at)))::integer into org, length_
  from public.group_sessions s join public.study_groups g on g.id = s.group_id where s.id = new.session_id;
  if exists (select 1 from private.live_class_usage u where u.session_id = new.session_id) then return new; end if;
  perform private.plan_check(org, 'live_class_seconds', length_, month_);
  insert into private.live_class_usage(session_id, organization_id, month, seconds) values (new.session_id, org, month_, length_);
  return new;
end $$;
create trigger plan_count_live_class before insert on private.live_class_rooms for each row execute function private.plan_count_live_class();
create function private.plan_recount_live_class() returns trigger language plpgsql security definer set search_path='' as $$
begin
  update private.live_class_usage set seconds = greatest(seconds, ceil(extract(epoch from (new.ends_at - new.starts_at)))::integer) where session_id = new.id;
  return new;
end $$;
create trigger plan_recount_live_class after update of starts_at, ends_at on public.group_sessions
  for each row execute function private.plan_recount_live_class();
-- Classes already opened before this migration.
insert into private.live_class_usage(session_id, organization_id, month, seconds)
select r.session_id, private.offering_space(g.offering_id), private.cairo_month(r.started_at), ceil(extract(epoch from (s.ends_at - s.starts_at)))::integer
from private.live_class_rooms r join public.group_sessions s on s.id = r.session_id join public.study_groups g on g.id = s.group_id;

-- ---------------------------------------------------------------------------------------
-- 4. The read for the space's people.
-- ---------------------------------------------------------------------------------------
create function private.plan_usage(p_org uuid) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  if p_org is null or private.has_org_role(p_org, array['owner','admin','teacher']) is not true then
    raise exception 'Plan unavailable' using errcode = '42501'; end if;
  return jsonb_build_object(
    'organizationId', p_org,
    'plan', (select jsonb_build_object('code', p.code, 'name', p.name) from private.organization_plans a join private.plans p on p.id = a.plan_id where a.organization_id = p_org),
    'month', to_char(private.cairo_month(now()), 'YYYY-MM'),
    'limits', (select jsonb_agg(jsonb_build_object('metric', m.metric, 'unit', m.unit, 'period', m.period,
                  'used', private.plan_used(p_org, m.metric), 'limit', l.limit_value, 'hard', coalesce(l.limit_value is not null and l.hard, false)) order by m.n)
               from (values (1,'active_students','students','now'), (2,'storage_bytes','bytes','now'), (3,'video_seconds','seconds','now'),
                            (4,'live_class_seconds','seconds','month')) m(n, metric, unit, period)
               cross join lateral private.plan_limit(p_org, m.metric) l),
    'videosWithoutLength', (select count(distinct v.video_id) from private.segment_videos v
               where private.segment_space(v.segment_id) = p_org and not exists (select 1 from private.video_durations d where d.video_id = v.video_id)));
end $$;
create function public.plan_usage(p_org uuid) returns jsonb language sql volatile security invoker set search_path='' as $$ select private.plan_usage(p_org) $$;

-- ---------------------------------------------------------------------------------------
-- 5. The operator's writes (no admin screen yet).
-- ---------------------------------------------------------------------------------------
-- p_limits: {"active_students":{"limit":50,"hard":true}, ...}. The plan gets exactly these limits.
create function private.upsert_plan(p_code text, p_name text, p_limits jsonb) returns void language plpgsql security definer set search_path='' as $$
declare plan_ uuid;
begin
  if jsonb_typeof(p_limits) is distinct from 'object' then raise exception 'Invalid input' using errcode = '23514'; end if;
  insert into private.plans(code, name) values (p_code, p_name) on conflict (code) do update set name = excluded.name returning id into plan_;
  delete from private.plan_limits where plan_id = plan_;
  insert into private.plan_limits(plan_id, metric, limit_value, hard)
  select plan_, k, (v->>'limit')::bigint, coalesce((v->>'hard')::boolean, true) from jsonb_each(p_limits) t(k, v);
end $$;
create function private.set_organization_plan(p_org uuid, p_code text) returns void language plpgsql security definer set search_path='' as $$
declare plan_ uuid;
begin
  if p_code is null then delete from private.organization_plans where organization_id = p_org; return; end if;
  select id into plan_ from private.plans where code = p_code;
  if plan_ is null then raise exception 'Unknown plan' using errcode = '23514'; end if;
  insert into private.organization_plans(organization_id, plan_id) values (p_org, plan_)
  on conflict (organization_id) do update set plan_id = excluded.plan_id, assigned_at = clock_timestamp();
end $$;
-- p_hard null removes the exception; p_limit null with p_hard set means unlimited for this space.
create function private.set_organization_limit(p_org uuid, p_metric text, p_limit bigint, p_hard boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_hard is null then delete from private.organization_limits where organization_id = p_org and metric = p_metric; return; end if;
  insert into private.organization_limits(organization_id, metric, limit_value, hard) values (p_org, p_metric, p_limit, p_hard)
  on conflict (organization_id, metric) do update set limit_value = excluded.limit_value, hard = excluded.hard;
end $$;
create function private.set_video_duration(p_video text, p_seconds integer) returns void language plpgsql security definer set search_path='' as $$
begin
  insert into private.video_durations(video_id, seconds) values (p_video, p_seconds)
  on conflict (video_id) do update set seconds = excluded.seconds;
end $$;
create function public.upsert_plan(p_code text, p_name text, p_limits jsonb) returns void language sql security invoker set search_path='' as $$ select private.upsert_plan(p_code, p_name, p_limits) $$;
create function public.set_organization_plan(p_org uuid, p_code text) returns void language sql security invoker set search_path='' as $$ select private.set_organization_plan(p_org, p_code) $$;
create function public.set_organization_limit(p_org uuid, p_metric text, p_limit bigint, p_hard boolean) returns void language sql security invoker set search_path='' as $$ select private.set_organization_limit(p_org, p_metric, p_limit, p_hard) $$;
create function public.set_video_duration(p_video text, p_seconds integer) returns void language sql security invoker set search_path='' as $$ select private.set_video_duration(p_video, p_seconds) $$;

-- ---------------------------------------------------------------------------------------
-- 6. The demo space gets the demo plan while it is filled (docs/ai/DEMO_DATA.md). No demo seed function is replaced.
-- ---------------------------------------------------------------------------------------
select private.upsert_plan('demo', 'Demo plan', '{"active_students":{"limit":50,"hard":true},"storage_bytes":{"limit":5368709120,"hard":true},
  "video_seconds":{"limit":72000,"hard":true},"live_class_seconds":{"limit":144000,"hard":false}}');
create function private.demo_plan_follow() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.filled_at is not null then
    insert into private.organization_plans(organization_id, plan_id)
    select new.organization_id, id from private.plans where code = 'demo' on conflict (organization_id) do nothing;
  else
    -- Clear: the demo plan goes (a real plan given by the owner stays), and so does the time the demo's classes counted.
    delete from private.organization_plans a using private.plans p where a.organization_id = new.organization_id and p.id = a.plan_id and p.code = 'demo';
    delete from private.live_class_usage where organization_id = new.organization_id;
  end if;
  return new;
end $$;
create trigger demo_plan_follow after update of filled_at on private.demo_spaces for each row execute function private.demo_plan_follow();
insert into private.organization_plans(organization_id, plan_id)
select d.organization_id, p.id from private.demo_spaces d cross join private.plans p where d.filled_at is not null and p.code = 'demo';

-- ---------------------------------------------------------------------------------------
-- 7. Grants.
-- ---------------------------------------------------------------------------------------
revoke all on function private.course_space(uuid), private.offering_space(uuid), private.segment_space(uuid), private.cairo_month(timestamptz),
  private.plan_used(uuid,text,date), private.plan_limit(uuid,text), private.plan_check(uuid,text,bigint,date), private.plan_guard_enrollment(), private.plan_guard_file(),
  private.plan_guard_video_link(), private.plan_count_live_class(), private.plan_recount_live_class(), private.demo_plan_follow()
  from public, anon, authenticated;
revoke all on function private.plan_usage(uuid), public.plan_usage(uuid) from public, anon;
grant execute on function private.plan_usage(uuid), public.plan_usage(uuid) to authenticated;
revoke all on function private.upsert_plan(text,text,jsonb), public.upsert_plan(text,text,jsonb), private.set_organization_plan(uuid,text), public.set_organization_plan(uuid,text),
  private.set_organization_limit(uuid,text,bigint,boolean), public.set_organization_limit(uuid,text,bigint,boolean),
  private.set_video_duration(text,integer), public.set_video_duration(text,integer) from public, anon, authenticated;
grant execute on function private.upsert_plan(text,text,jsonb), public.upsert_plan(text,text,jsonb), private.set_organization_plan(uuid,text), public.set_organization_plan(uuid,text),
  private.set_organization_limit(uuid,text,bigint,boolean), public.set_organization_limit(uuid,text,bigint,boolean),
  private.set_video_duration(text,integer), public.set_video_duration(text,integer) to service_role;

notify pgrst,'reload schema';
commit;
