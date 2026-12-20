-- Unambiguous, verified Madhouse email matches use the same canonical
-- membership claim RPC as invitation redemption. No account is created here.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_auto_link_verified_imported_member()') is null
     or to_regprocedure('public.club_claim_existing_member(uuid,uuid)') is null
     or to_regprocedure('public.club_list_my_memberships()') is null
     or to_regprocedure('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)') is null then
    raise exception 'Canonical verified Madhouse member-linking prerequisites are missing';
  end if;
  if position('if not c.acceptance_test then' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
     or position('acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0 then
    raise exception 'Synthetic acceptance credential protections are missing';
  end if;
end;
$preflight$;

create or replace function public.club_auto_link_verified_imported_member()
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_email text;
  v_user uuid:=auth.uid();
  v_org public.club_organisations%rowtype;
  v_customer public.club_customers%rowtype;
  v_count integer;
  v_local text;
  v_domain text;
begin
  if v_user is null then return jsonb_build_object('state','sign_in_required'); end if;
  select lower(btrim(email)) into v_email from auth.users
    where id=v_user and email_confirmed_at is not null;
  if v_email is null then return jsonb_build_object('state','email_verification_required'); end if;
  select * into v_org from public.club_organisations where slug='madhouse-gym' and active;
  if not found then return jsonb_build_object('state','not_available'); end if;
  if exists(select 1 from public.club_customers where organisation_id=v_org.id and user_id=v_user) then
    return jsonb_build_object('state','already_linked');
  end if;
  v_local:=split_part(v_email,'@',1);
  v_domain:=split_part(v_email,'@',2);
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or v_domain in ('example.com','example.net','example.org','invalid','localhost')
     or v_local in ('admin','family','info','membership','noreply','no-reply','shared','test','unknown','placeholder')
     or v_local like '%placeholder%' then
    return jsonb_build_object('state','shared_or_placeholder');
  end if;

  select count(*) into v_count from public.club_customers c
    where c.organisation_id=v_org.id and lower(btrim(c.email))=v_email;
  if v_count=0 then return jsonb_build_object('state','no_match'); end if;
  if v_count<>1 then return jsonb_build_object('state','ambiguous'); end if;
  select c.* into v_customer from public.club_customers c
    where c.organisation_id=v_org.id and lower(btrim(c.email))=v_email and c.user_id is null
    for update;
  if not found then return jsonb_build_object('state','identity_review_required'); end if;
  if public.club_imported_member_email_is_ambiguous(v_org.id,v_customer.id,v_email) then
    return jsonb_build_object('state','shared_or_ambiguous_email');
  end if;

  -- The canonical claimant rechecks auth.uid(), verified email, unique customer,
  -- existing account conflicts, household holders and entitlements, and audits.
  perform public.club_claim_existing_member(v_org.id,v_customer.id);
  return jsonb_build_object('state','linked','customer_id',v_customer.id,
    'acceptance_test',coalesce(v_customer.acceptance_test,false));
exception when unique_violation then
  if exists(select 1 from public.club_customers where organisation_id=v_org.id and user_id=v_user) then
    return jsonb_build_object('state','already_linked');
  end if;
  return jsonb_build_object('state','ambiguous');
end; $$;
revoke all on function public.club_auto_link_verified_imported_member() from public,anon;
grant execute on function public.club_auto_link_verified_imported_member() to authenticated;

-- Keep the existing Member Area RPC as the shared backend entry point used by
-- browser and native clients. Recognition precedes its unchanged result set.
create or replace function public.club_list_my_memberships()
returns setof jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_link_result jsonb;
begin
  if auth.uid() is null then return; end if;
  v_link_result:=public.club_auto_link_verified_imported_member();
  return query
  select jsonb_build_object(
    'organisation',jsonb_build_object('id',o.id,'name',o.name,'slug',o.slug,'active',o.active,'branding',o.branding),
    'membership',jsonb_build_object('id',m.id,'product_name',p.name,'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at)
  )
  from public.club_membership_holders h
  join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_organisations o on o.id=m.organisation_id
  where h.user_id=auth.uid() and o.active
  union all
  select jsonb_build_object(
    'organisation',jsonb_build_object('id',o.id,'name',o.name,'slug',o.slug,'active',o.active,'branding',o.branding),
    'membership',null
  )
  from public.club_customers c
  join public.club_organisations o on o.id=c.organisation_id and o.active
  where c.user_id=auth.uid() and not exists (
    select 1 from public.club_membership_holders h where h.organisation_id=c.organisation_id and h.user_id=auth.uid()
  );
end; $$;
revoke all on function public.club_list_my_memberships() from public,anon;
grant execute on function public.club_list_my_memberships() to authenticated;

-- Postflight: functions remain invokable only by authenticated sessions, and
-- the Member Area read now invokes canonical auto-link before returning rows.
do $postflight$
begin
  if has_function_privilege('anon','public.club_auto_link_verified_imported_member()','execute')
     or not has_function_privilege('authenticated','public.club_auto_link_verified_imported_member()','execute')
     or has_function_privilege('anon','public.club_list_my_memberships()','execute')
     or not has_function_privilege('authenticated','public.club_list_my_memberships()','execute')
     or position('club_auto_link_verified_imported_member()' in pg_get_functiondef('public.club_list_my_memberships()'::regprocedure))=0
     or position('club_claim_existing_member(v_org.id,v_customer.id)' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('if not c.acceptance_test then' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or position('acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0 then
    raise exception 'Verified auto-link postflight failed';
  end if;
end;
$postflight$;

commit;
