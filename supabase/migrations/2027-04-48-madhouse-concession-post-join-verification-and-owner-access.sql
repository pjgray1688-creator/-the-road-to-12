begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_membership_join_requests') is null
    or to_regclass('public.club_membership_product_rules') is null
    or to_regclass('public.club_membership_eligibility_verifications') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_staff_permission_overrides') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
    or to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
    or to_regclass('public.club_members') is null
    or to_regclass('public.club_audit_events') is null then
    raise exception 'Madhouse concession verification prerequisites are missing';
  end if;
  if not exists(select 1 from public.club_members where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and user_id='db8c0932-ec65-40c7-b054-05b820078e5c'::uuid and active) then
    raise exception 'The verified Peter Gray Madhouse staff identity is missing or inactive; no role was changed';
  end if;
end;
$preflight$;

-- Peter receives the existing Owner capability set in this Madhouse
-- organisation only. This does not change ownership or other organisation roles.
update public.club_members
  set role='owner'
  where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and user_id='db8c0932-ec65-40c7-b054-05b820078e5c'::uuid and active and role is distinct from 'owner';

do $owner_overrides$
declare removed integer;
begin
  delete from public.club_staff_permission_overrides
    where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and user_id='db8c0932-ec65-40c7-b054-05b820078e5c'::uuid;
  get diagnostics removed=row_count;
  if removed>0 then
    insert into public.club_audit_events(organisation_id,actor_role,action,target_type,target_id,reason,metadata)
      values('fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,'system','staff.owner_capability_overrides_cleared',
        'club_member','db8c0932-ec65-40c7-b054-05b820078e5c'::uuid,
        'Applied Madhouse owner-level access requested for Peter Gray.',jsonb_build_object('removed_override_count',removed,'scope','Madhouse organisation only'));
  end if;
end;
$owner_overrides$;

create or replace function public.club_guard_membership_checkout_eligibility() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.status='payment_pending' and old.status is distinct from new.status
    and exists(select 1 from public.club_membership_product_rules rule where rule.product_id=new.product_id
      and rule.organisation_id=new.organisation_id and rule.eligibility_verification_required)
    and (
      (new.organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and not exists(
        select 1 from public.club_membership_eligibility_verifications verification
        where verification.organisation_id=new.organisation_id and verification.join_request_id=new.id and verification.status='approved'))
      or (new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and exists(
        select 1 from public.club_membership_eligibility_verifications verification
        where verification.organisation_id=new.organisation_id and verification.join_request_id=new.id and verification.status='rejected'))
    ) then
    raise exception 'Membership eligibility decision prevents checkout' using errcode='22023';
  end if;
  return new;
end; $$;

create or replace function public.club_verify_membership_eligibility(
  p_organisation_id uuid,p_join_request_id uuid,p_status text,p_evidence_note text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; v public.club_membership_eligibility_verifications%rowtype; actor_role text;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Eligibility verification is not permitted' using errcode='42501';
  end if;
  if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or p_status not in ('approved','rejected') or char_length(btrim(coalesce(p_evidence_note,''))) not between 3 and 500 then
    raise exception 'Record a Madhouse concession decision and concise verification note' using errcode='22023';
  end if;
  select * into r from public.club_membership_join_requests
    where id=p_join_request_id and organisation_id=p_organisation_id for update;
  if not found or r.membership_id is null or r.status not in ('active','completed') then
    raise exception 'Only a completed new Madhouse membership can be verified after joining' using errcode='P0002';
  end if;
  if not exists(select 1 from public.club_membership_product_rules rule
    where rule.product_id=r.product_id and rule.organisation_id=r.organisation_id
      and rule.catalogue_code='madhouse.membership.discount.v1' and rule.eligibility_verification_required) then
    raise exception 'This joining request is not a new Concession Monthly membership' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_memberships m where m.id=r.membership_id and m.organisation_id=r.organisation_id
    and m.product_id=r.product_id and m.status='active'
    and exists(select 1 from public.club_membership_holders h
      where h.organisation_id=m.organisation_id and h.membership_id=m.id
        and (h.customer_id=r.customer_id or (h.customer_id is null and exists(
          select 1 from public.club_customers linked where linked.id=r.customer_id and linked.organisation_id=r.organisation_id
            and linked.user_id=h.user_id))))) then
    raise exception 'The joining request does not match its activated membership' using errcode='40001';
  end if;
  insert into public.club_membership_eligibility_verifications(organisation_id,join_request_id,product_id,customer_id,status,evidence_note,verified_by)
    values(r.organisation_id,r.id,r.product_id,r.customer_id,p_status,btrim(p_evidence_note),auth.uid())
  on conflict(organisation_id,join_request_id) do update set status=excluded.status,evidence_note=excluded.evidence_note,
    verified_by=auth.uid(),verified_at=now() returning * into v;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'membership.concession_eligibility_'||p_status,'club_membership',r.membership_id,
      btrim(p_evidence_note),jsonb_build_object('join_request_id',r.id,'product_id',r.product_id,'decision',p_status,'verified_at',v.verified_at));
  return to_jsonb(v);
end; $$;
revoke all on function public.club_verify_membership_eligibility(uuid,uuid,text,text) from public,anon;
grant execute on function public.club_verify_membership_eligibility(uuid,uuid,text,text) to authenticated;

create or replace function public.club_list_madhouse_pending_concession_verifications(
  p_organisation_id uuid,p_location_id uuid default null,p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign')
    or p_limit not between 1 and 250 then
    raise exception 'Concession verification queue is not permitted' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(item) order by item.joined_at desc,item.request_id)
    from (select request.id request_id,request.customer_id,request.membership_id,request.product_id,
      customer.display_name member_name,customer.email,product.name membership_name,product.price_minor,
      location.id location_id,location.name venue,request.created_at joined_at,request.status request_status,
      request.payment_state,request.recurring_authority_state,m.ends_at paid_through_at
      from public.club_membership_join_requests request
      join public.club_memberships m on m.id=request.membership_id and m.organisation_id=request.organisation_id
        and m.product_id=request.product_id and m.status='active'
      join public.club_customers customer on customer.id=request.customer_id and customer.organisation_id=request.organisation_id
      join public.club_products product on product.id=request.product_id and product.organisation_id=request.organisation_id
      join public.club_membership_product_rules rule on rule.product_id=request.product_id and rule.organisation_id=request.organisation_id
        and rule.catalogue_code='madhouse.membership.discount.v1' and rule.eligibility_verification_required
      left join public.club_locations location on location.id=request.location_id and location.organisation_id=request.organisation_id
      where request.organisation_id=p_organisation_id and request.status in ('active','completed')
        and request.location_id is not null and public.club_location_authorized(p_organisation_id,request.location_id)
        and (p_location_id is null or (request.location_id=p_location_id and public.club_location_authorized(p_organisation_id,p_location_id)))
        and not exists(select 1 from public.club_membership_eligibility_verifications verification
          where verification.organisation_id=request.organisation_id and verification.join_request_id=request.id)
      order by request.created_at desc limit p_limit) item),'[]'::jsonb);
end; $$;
revoke all on function public.club_list_madhouse_pending_concession_verifications(uuid,uuid,integer) from public,anon;
grant execute on function public.club_list_madhouse_pending_concession_verifications(uuid,uuid,integer) to authenticated;

do $postflight$
begin
  if not exists(select 1 from public.club_members m where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
      and m.user_id='db8c0932-ec65-40c7-b054-05b820078e5c'::uuid and m.active and m.role='owner')
    or not ('memberships.manage'=any(public.club_capabilities_for_role('owner'))
      and 'finance.manage'=any(public.club_capabilities_for_role('owner'))
      and 'staff.permissions_manage'=any(public.club_capabilities_for_role('owner'))) then
    raise exception 'Peter Gray does not receive the Madhouse Owner capability set';
  end if;
  if not has_function_privilege('authenticated','public.club_list_madhouse_pending_concession_verifications(uuid,uuid,integer)','execute')
    or has_function_privilege('anon','public.club_list_madhouse_pending_concession_verifications(uuid,uuid,integer)','execute') then
    raise exception 'Concession queue function privileges are incorrect';
  end if;
end;
$postflight$;

commit;
