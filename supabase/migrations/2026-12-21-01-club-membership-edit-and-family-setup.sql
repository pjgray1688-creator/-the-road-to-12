-- Production-safe correction for membership editing and in-profile Family setup.
-- No provider calls or collection changes are made by these RPCs.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null
     or to_regprocedure('public.club_assign_membership(uuid,uuid,uuid,uuid[],timestamptz,timestamptz,text,text)') is null
     or to_regprocedure('public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)') is null
     or to_regprocedure('public.club_set_membership_household_member(uuid,uuid,uuid,text,text,text)') is null
     or to_regclass('public.club_membership_shared_contracts') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_membership_household_events') is null then
    raise exception 'Membership editing and Family setup prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='ends_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='assignment_idempotency_key')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_membership_shared_contracts' and column_name='agreed_amount_minor') then
    raise exception 'Membership or negotiated Family contract columns are incomplete';
  end if;
end;
$preflight$;

-- Preserve reviewed Club Manager date corrections when the original import row
-- has an older expiry. Product-derived duration remains the fallback only.
create or replace function public.club_set_fixed_term_membership_boundary()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare p public.club_products%rowtype; j public.club_membership_join_requests%rowtype; po public.club_paypal_pay_in_3_orders%rowtype;
  row_data public.club_member_import_rows%rowtype; start_date date; expiry_date date; term_value integer; term_unit text;
begin
  select * into p from public.club_products where id=new.product_id and organisation_id=new.organisation_id;
  if not found or p.is_lifetime then return new; end if;
  -- R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1
  if tg_op='UPDATE' and new.source='legacy_import' and new.import_row_id is not null
     and p.legacy_import_category is null and new.ends_at is distinct from old.ends_at then
    if new.ends_at is null then raise exception 'A non-lifetime legacy membership cannot have open-ended validity' using errcode='22023'; end if;
    if new.ends_at<=now() then new.status:='expired'; end if;
    return new;
  end if;
  if new.source='legacy_import' and new.import_row_id is not null then
    select * into row_data from public.club_member_import_rows where id=new.import_row_id and organisation_id=new.organisation_id;
    if found then
      if row_data.normalized_values->>'startDate' ~ '^\d{4}-\d{2}-\d{2}$' then start_date:=(row_data.normalized_values->>'startDate')::date; end if;
      if row_data.normalized_values->>'endDate' ~ '^\d{4}-\d{2}-\d{2}$' then expiry_date:=(row_data.normalized_values->>'endDate')::date; end if;
    end if;
    if start_date is not null then new.starts_at:=start_date::timestamp at time zone 'Europe/London'; end if;
    if expiry_date is not null then new.ends_at:=(expiry_date+1)::timestamp at time zone 'Europe/London';
    elsif new.ends_at is null and p.fixed_term_value is not null then new.ends_at:=public.club_fixed_term_end(new.starts_at,p.fixed_term_value,p.fixed_term_unit); end if;
    if new.ends_at is not null and new.ends_at<=now() then new.status:='expired'; end if;
    return new;
  end if;
  if new.source in ('purchase','member_join') then
    if new.assignment_idempotency_key like 'join:%' then
      select * into j from public.club_membership_join_requests where id=substring(new.assignment_idempotency_key from 6)::uuid and organisation_id=new.organisation_id;
      if found then term_value:=j.fixed_term_value_snapshot; term_unit:=j.fixed_term_unit_snapshot; end if;
    elsif new.assignment_idempotency_key like 'paypal-pay-in-3:%' then
      select * into po from public.club_paypal_pay_in_3_orders where id=substring(new.assignment_idempotency_key from 17)::uuid and organisation_id=new.organisation_id;
      if found then term_value:=po.fixed_term_value_snapshot; term_unit:=po.fixed_term_unit_snapshot; end if;
    end if;
    if term_value is not null then new.ends_at:=public.club_fixed_term_end(new.starts_at,term_value,term_unit); end if;
  elsif new.source='staff_assignment' and new.ends_at is null and p.fixed_term_value is not null then
    new.ends_at:=public.club_fixed_term_end(new.starts_at,p.fixed_term_value,p.fixed_term_unit);
  end if;
  return new;
end;
$$;
revoke all on function public.club_set_fixed_term_membership_boundary() from public,anon,authenticated;

create or replace function public.club_update_manual_membership(
  p_organisation_id uuid,p_membership_id uuid,p_product_id uuid,p_status text,p_starts_on date,p_ends_on date,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare m public.club_memberships%rowtype; old_product uuid; old_status text; p public.club_products%rowtype;
  actor_role text; old_ends timestamptz; new_ends timestamptz; changed_product boolean; had_billing boolean;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'memberships.manage') then
    raise exception 'Membership management is not permitted' using errcode='42501';
  end if;
  if p_status not in ('active','paused','expired') or p_starts_on is null
     or nullif(btrim(p_reason),'') is null or char_length(btrim(p_reason)) not between 8 and 500 then
    raise exception 'Choose a valid status and membership dates, and record a reason' using errcode='22023';
  end if;
  select * into m from public.club_memberships where id=p_membership_id and organisation_id=p_organisation_id for update;
  if not found then raise exception 'Membership is not available' using errcode='P0002'; end if;
  if m.status='cancelled' or m.ended_at is not null then raise exception 'Cancelled or ended membership requires a separate reviewed process' using errcode='22023'; end if;
  if m.source not in ('legacy_import','staff_assignment','manual') then raise exception 'This membership source is not editable here' using errcode='22023'; end if;
  select * into p from public.club_products where id=p_product_id and organisation_id=p_organisation_id for share;
  if not found or p.kind<>'membership' or ((p.archived_at is not null or p.legacy_import_category is not null) and p.id is distinct from m.product_id) then
    raise exception 'Choose a current membership product; an existing historic product may be retained but not newly assigned' using errcode='22023';
  end if;
  changed_product:=m.product_id is distinct from p.id;
  if changed_product and (
      exists(select 1 from public.club_membership_billing_arrangements a where a.membership_id=m.id and a.organisation_id=p_organisation_id)
      or exists(select 1 from public.club_membership_billing_obligations o where o.membership_id=m.id and o.organisation_id=p_organisation_id)
      or exists(select 1 from public.club_membership_shared_contracts s where s.membership_id=m.id and s.organisation_id=p_organisation_id)) then
    raise exception 'A payment or household arrangement protects this product. Update verified dates here or use the specific contract workflow; collection terms were not changed' using errcode='55000';
  end if;
  if p_starts_on>current_date and p_status='active' then raise exception 'A future membership cannot be active yet' using errcode='22023'; end if;
  if p_status='active' and p_ends_on is not null and p_ends_on<current_date and not p.is_lifetime then raise exception 'An expired membership cannot be marked active' using errcode='22023'; end if;
  if p.is_lifetime then new_ends:=null;
  elsif p_ends_on is null or p_ends_on<p_starts_on then raise exception 'A valid end date is required for this membership product' using errcode='22023';
  else new_ends:=(p_ends_on+1)::timestamp at time zone 'Europe/London'; end if;
  if changed_product and exists(select 1 from public.club_entitlement_usage u join public.club_entitlement_grants g on g.id=u.grant_id where g.membership_id=m.id and g.organisation_id=p_organisation_id) then
    raise exception 'This membership has recorded entitlement use; its product cannot be changed here' using errcode='55000';
  end if;
  old_product:=m.product_id; old_status:=m.status; old_ends:=m.ends_at;
  if changed_product then delete from public.club_entitlement_grants where membership_id=m.id and organisation_id=p_organisation_id; end if;
  -- The legacy expiry trigger honours an explicit ends_at change and will not
  -- restore the stale import-row expiry. Keep the write limited to installed columns.
  update public.club_memberships set product_id=p.id,status=p_status,starts_at=(p_starts_on::timestamp at time zone 'Europe/London'),ends_at=new_ends
    where id=m.id and organisation_id=p_organisation_id returning * into m;
  if not changed_product then
    update public.club_entitlement_grants set starts_at=m.starts_at,ends_at=m.ends_at
      where membership_id=m.id and organisation_id=p_organisation_id;
    update public.club_membership_shared_contracts set paid_through_date=case when m.ends_at is null then null else (m.ends_at at time zone 'Europe/London')::date-1 end
      where membership_id=m.id and organisation_id=p_organisation_id;
  end if;
  if m.status='active' then
    insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,
      allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
    select c.user_id,p_organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,
      e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source
    from public.club_membership_holders h
    join public.club_customers c on c.organisation_id=h.organisation_id and (c.id=h.customer_id or c.user_id=h.user_id)
    join public.club_members cm on cm.organisation_id=p_organisation_id and cm.user_id=c.user_id and cm.active
    join auth.users u on u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)
    join public.club_product_entitlements e on e.product_id=m.product_id and e.organisation_id=p_organisation_id
    where h.membership_id=m.id and h.organisation_id=p_organisation_id and c.user_id is not null
      and not exists(select 1 from public.club_entitlement_grants old where old.user_id=c.user_id and old.organisation_id=p_organisation_id and old.membership_id=m.id and old.entitlement_key=e.entitlement_key);
  end if;
  select role into actor_role from public.club_members where organisation_id=p_organisation_id and user_id=auth.uid() and active;
  select exists(select 1 from public.club_membership_billing_arrangements a where a.membership_id=m.id and a.organisation_id=p_organisation_id)
    or exists(select 1 from public.club_membership_billing_obligations o where o.membership_id=m.id and o.organisation_id=p_organisation_id) into had_billing;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,reason,metadata)
  values(p_organisation_id,auth.uid(),actor_role,'membership.manually_updated','membership',m.id,btrim(p_reason),
    jsonb_build_object('previous_product_id',old_product,'product_id',m.product_id,'previous_status',old_status,'new_status',m.status,
      'previous_ends_at',old_ends,'new_ends_at',m.ends_at,'provider_authority_changed',false,'billing_records_preserved',had_billing));
  return jsonb_build_object('id',m.id,'product_id',m.product_id,'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at,'billing_records_preserved',had_billing);
end;
$$;
alter function public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text) owner to postgres;
revoke all on function public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text) from public,anon,authenticated;
grant execute on function public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text) to authenticated;

do $postflight$
declare definition text:=pg_get_functiondef('public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)'::regprocedure);
begin
  if position('updated_at' in definition)>0
     or position('billing_records_preserved' in definition)=0
     or position('R12_EXPLICIT_LEGACY_EXPIRY_UPDATE_V1' in pg_get_functiondef('public.club_set_fixed_term_membership_boundary()'::regprocedure))=0
     or not has_function_privilege('authenticated','public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)','execute')
     or has_function_privilege('anon','public.club_update_manual_membership(uuid,uuid,uuid,text,date,date,text)','execute') then
    raise exception 'Membership edit correction postflight failed';
  end if;
end;
$postflight$;

notify pgrst,'reload schema';
commit;
