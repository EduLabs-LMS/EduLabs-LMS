-- Support helpers (post-V1 job 9): the reads behind the Support helpers page of the platform admin portal, and the one question the notification settings ask.
-- DRAFT: not applied anywhere but the disposable local test database. One transaction. New functions only: no table, no data, no replaced function.
--
-- Adding and removing a helper stays where it is: public.platform_support_operator (20261223120000), platform administrators only, audited. What was missing is
--   * the list of the helpers (private.support_operators is readable by no role), and
--   * which account a person signs in with. The database keeps no e-mail address, so the server asks Firebase for the account of an address and passes its
--     subject here. Only an account of the SAME issuer as the administrator's own verified token is found, so nothing can name an account of another project.
-- Both refuse everybody who is not a platform administrator.
--
-- receives_support_tickets answers only about the caller: may this person answer tickets in any space? It asks private.support_staff_for, the rule support_command
-- itself uses, for each space the person is an active member of (and once without a space, which is the EduLabs helpers' own case).
begin;

create function private.platform_support_helpers() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if private.current_app_user_id() is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('userId',o.user_id,'name',p.display_name,'accountActive',p.status='active',
   'subject',(select e.subject from private.external_identities e where e.profile_id=o.user_id and e.issuer=auth.jwt()->>'iss' and e.status='active' order by e.subject limit 1))
   order by lower(coalesce(p.display_name,'')),o.user_id)
  from private.support_operators o join public.profiles p on p.id=o.user_id where o.active),'[]'::jsonb);
end $$;

create function private.platform_support_candidate(p_subject text) returns uuid language plpgsql stable security definer set search_path='' as $$
declare found_ uuid;
begin
 if private.current_app_user_id() is null or not private.is_platform_admin() then raise exception 'Platform administration denied' using errcode='42501';end if;
 if coalesce(length(p_subject),0) not between 1 and 128 then raise exception 'Invalid input' using errcode='22023';end if;
 select e.profile_id into found_ from private.external_identities e join public.profiles p on p.id=e.profile_id
  where e.issuer=auth.jwt()->>'iss' and e.subject=p_subject and e.status='active' and p.status='active';
 if found_ is null then raise exception 'Account not found or not active' using errcode='PT404';end if;
 return found_;
end $$;

create function private.receives_support_tickets() returns boolean language plpgsql stable security definer set search_path='' as $$
declare u uuid:=private.current_app_user_id();
begin
 if u is null then raise exception 'Sign in required' using errcode='42501';end if;
 return private.support_staff_for(null,u)
  or exists(select 1 from public.organization_memberships m where m.user_id=u and m.status='active' and private.support_staff_for(m.organization_id,u));
end $$;

create function public.platform_support_helpers() returns jsonb language sql stable security invoker set search_path='' as $$select private.platform_support_helpers()$$;
create function public.platform_support_candidate(p_subject text) returns uuid language sql stable security invoker set search_path='' as $$select private.platform_support_candidate(p_subject)$$;
create function public.receives_support_tickets() returns boolean language sql stable security invoker set search_path='' as $$select private.receives_support_tickets()$$;

revoke all on function private.platform_support_helpers(),public.platform_support_helpers(),private.platform_support_candidate(text),public.platform_support_candidate(text),
 private.receives_support_tickets(),public.receives_support_tickets() from public,anon,authenticated,service_role;
grant execute on function private.platform_support_helpers(),public.platform_support_helpers(),private.platform_support_candidate(text),public.platform_support_candidate(text),
 private.receives_support_tickets(),public.receives_support_tickets() to authenticated;

notify pgrst,'reload schema';
commit;
