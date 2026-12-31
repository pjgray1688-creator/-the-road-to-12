begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regclass('public.club_memberships') is null
    or to_regclass('public.club_membership_shared_contracts') is null
    or to_regclass('public.club_membership_holders') is null
    or to_regclass('public.club_membership_billing_arrangements') is null
    or to_regclass('public.club_membership_billing_obligations') is null
    or to_regclass('public.club_customers') is null
    or to_regclass('public.club_audit_events') is null
    or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Shared-payer management prerequisites are missing';
  end if;
  if exists(
    select 1 from (values
      ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','status'),('club_memberships','ended_at'),
      ('club_membership_shared_contracts','membership_id'),('club_membership_shared_contracts','organisation_id'),
      ('club_membership_shared_contracts','responsible_payer_customer_id'),('club_membership_shared_contracts','terms_set_by'),
      ('club_membership_shared_contracts','terms_set_at'),('club_membership_shared_contracts','updated_at'),
      ('club_membership_holders','membership_id'),('club_membership_holders','organisation_id'),('club_membership_holders','customer_id'),('club_membership_holders','user_id'),
      ('club_membership_billing_arrangements','membership_id'),('club_membership_billing_arrangements','organisation_id'),
      ('club_membership_billing_arrangements','customer_id'),('club_membership_billing_arrangements','user_id'),
      ('club_membership_billing_obligations','membership_id'),('club_membership_billing_obligations','organisation_id'),('club_membership_billing_obligations','state'),
      ('club_customers','id'),('club_customers','organisation_id'),('club_customers','user_id'),('club_customers','status')
    ) required(table_name,column_name)
    where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)
  ) then raise exception 'Shared-payer management schema columns are incomplete'; end if;
end;
$preflight$;

create or replace function public.club_change_shared_membership_responsible_payer(
  p_organisation_id uuid,p_membership_id uuid,p_payer_customer_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; contract public.club_membership_shared_contracts%rowtype;
  payer public.club_customers%rowtype; old_payer_id uuid;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage')
    or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Shared membership payer management is not permitted' using errcode='42501';
  end if;
  if p_organisation_id is null or p_membership_id is null or p_payer_customer_id is null
    or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then
    raise exception 'Choose a covered payer and record the reason for this change' using errcode='22023';
  end if;

  select * into m from public.club_memberships
    where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found or m.status not in ('active','paused') or m.ended_at is not null then
    raise exception 'A current shared membership is required' using errcode='22023';
  end if;
  select * into contract from public.club_membership_shared_contracts
    where membership_id=m.id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'This membership has no shared contract' using errcode='22023'; end if;

  select * into payer from public.club_customers
    where id=p_payer_customer_id and organisation_id=p_organisation_id for share;
  if not found or lower(coalesce(payer.status,'')) not in ('member','customer','guest')
    or coalesce((to_jsonb(payer)->>'acceptance_test')::boolean,false) then
    raise exception 'Choose a real member in this organisation' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_membership_holders h
    where h.organisation_id=p_organisation_id and h.membership_id=m.id
      and (h.customer_id=payer.id or (payer.user_id is not null and h.user_id=payer.user_id))) then
    raise exception 'The new responsible payer must already be covered by this shared membership' using errcode='22023';
  end if;

  old_payer_id:=contract.responsible_payer_customer_id;
  if old_payer_id=payer.id then return jsonb_build_object('membership_id',m.id,'payer_customer_id',payer.id,'already_responsible',true,'provider_arrangement_changed',false); end if;

  if exists(select 1 from public.club_membership_billing_obligations o
    where o.organisation_id=p_organisation_id and o.membership_id=m.id
      and o.state in ('upcoming','due','payment_pending','failed','grace','retry_scheduled','overdue')) then
    raise exception 'Resolve the scheduled or outstanding payment with the current payer before changing responsibility. No payment or collection was changed.' using errcode='55000';
  end if;
  if exists(select 1 from public.club_membership_billing_arrangements a
    where a.organisation_id=p_organisation_id and a.membership_id=m.id
      and a.customer_id is distinct from payer.id
      and (payer.user_id is null or a.user_id is distinct from payer.user_id)) then
    raise exception 'The existing payment arrangement belongs to another payer. Update and verify provider ownership first; this action will not transfer or replace it.' using errcode='55000';
  end if;

  update public.club_membership_shared_contracts
    set responsible_payer_customer_id=payer.id,terms_set_by=auth.uid(),terms_set_at=now(),updated_at=now()
    where membership_id=m.id and organisation_id=p_organisation_id;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
    select p_organisation_id,auth.uid(),cm.role,'membership.shared_payer_changed','membership',m.id,btrim(p_reason),
      jsonb_build_object('previous_responsible_payer_customer_id',old_payer_id,
        'responsible_payer_customer_id',payer.id,'provider_arrangement_changed',false,'payment_records_changed',false)
    from public.club_members cm where cm.organisation_id=p_organisation_id and cm.user_id=auth.uid() and cm.active limit 1;
  if not found then raise exception 'Payer change could not be audited' using errcode='P0001'; end if;
  return jsonb_build_object('membership_id',m.id,'payer_customer_id',payer.id,'already_responsible',false,'provider_arrangement_changed',false);
end;
$$;

revoke all on function public.club_change_shared_membership_responsible_payer(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.club_change_shared_membership_responsible_payer(uuid,uuid,uuid,text) to authenticated;

do $postflight$
begin
  if not has_function_privilege('authenticated','public.club_change_shared_membership_responsible_payer(uuid,uuid,uuid,text)','execute')
    or has_function_privilege('anon','public.club_change_shared_membership_responsible_payer(uuid,uuid,uuid,text)','execute') then
    raise exception 'Shared-payer management permissions are incorrect';
  end if;
end;
$postflight$;

commit;
