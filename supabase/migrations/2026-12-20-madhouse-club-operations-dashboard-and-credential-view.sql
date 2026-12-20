-- Authorised Madhouse operations overview and read-only access-code retrieval.
-- Credential retrieval never creates, rotates, activates or unlocks a credential.
begin;

do $$
begin
  if to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_billing_arrangements') is null
     or to_regclass('public.club_membership_billing_obligations') is null
     or to_regclass('public.club_access_credentials') is null
     or to_regclass('public.club_access_keyring') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Madhouse operations prerequisites are missing';
  end if;
  if to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Canonical Club capability evaluator is missing';
  end if;
  if to_regprocedure('public.club_location_authorized(uuid,uuid)') is null
     or to_regprocedure('extensions.pgp_sym_decrypt(bytea,text)') is null
     or exists(
       select 1 from (values
         ('club_customers','id'),('club_customers','organisation_id'),('club_customers','user_id'),('club_customers','display_name'),('club_customers','email'),('club_customers','status'),('club_customers','created_at'),('club_customers','preferred_location_id'),
         ('club_members','organisation_id'),('club_members','user_id'),('club_members','preferred_location_id'),
         ('club_memberships','id'),('club_memberships','organisation_id'),('club_memberships','product_id'),('club_memberships','status'),('club_memberships','starts_at'),('club_memberships','ends_at'),
         ('club_products','id'),('club_products','organisation_id'),('club_products','name'),
         ('club_membership_holders','membership_id'),('club_membership_holders','organisation_id'),('club_membership_holders','customer_id'),('club_membership_holders','user_id'),
         ('club_membership_billing_arrangements','organisation_id'),('club_membership_billing_arrangements','membership_id'),('club_membership_billing_arrangements','customer_id'),('club_membership_billing_arrangements','payment_method_family'),('club_membership_billing_arrangements','provider_authority_state'),
         ('club_membership_billing_obligations','id'),('club_membership_billing_obligations','organisation_id'),('club_membership_billing_obligations','membership_id'),('club_membership_billing_obligations','customer_id'),('club_membership_billing_obligations','user_id'),('club_membership_billing_obligations','state'),('club_membership_billing_obligations','amount_minor'),('club_membership_billing_obligations','next_due_at'),('club_membership_billing_obligations','failure_reason'),
         ('club_locations','id'),('club_locations','organisation_id'),('club_locations','active'),
         ('club_access_credentials','organisation_id'),('club_access_credentials','customer_id'),('club_access_credentials','credential_type'),('club_access_credentials','permanent'),('club_access_credentials','status'),('club_access_credentials','secret_ciphertext'),('club_access_credentials','valid_from'),('club_access_credentials','valid_until'),('club_access_credentials','created_at'),
         ('club_access_keyring','singleton'),('club_access_keyring','key_material'),
         ('club_audit_events','organisation_id'),('club_audit_events','actor_user_id'),('club_audit_events','actor_role'),('club_audit_events','action'),('club_audit_events','target_type'),('club_audit_events','target_id'),('club_audit_events','metadata')
       ) required(table_name,column_name)
       where not exists(select 1 from information_schema.columns c where c.table_schema='public' and c.table_name=required.table_name and c.column_name=required.column_name)
     ) then
    raise exception 'Madhouse operations, venue permission, or credential schema prerequisites are missing';
  end if;
end $$;

create or replace function public.club_get_madhouse_operations_dashboard(p_organisation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public
as $$
declare
  result jsonb;
  can_finance boolean;
begin
  if auth.uid() is null
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member operations view is not permitted' using errcode='42501';
  end if;
  can_finance:=public.club_capability_allowed(p_organisation_id,auth.uid(),'payments.take');

  select jsonb_build_object(
    'financial_access',can_finance,
    'failed_payments',case when can_finance then coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',x.membership_id,'customer_id',x.customer_id,
        'display_name',x.display_name,'email',x.email,'state',x.state,'amount_minor',x.amount_minor,
        'next_due_at',x.next_due_at,'reason',x.failure_reason)
        order by x.next_due_at
      ) from (
        select distinct on (o.id) o.id,o.membership_id,o.customer_id,c.display_name,c.email,o.state,
          o.amount_minor,o.next_due_at,o.failure_reason
        from public.club_membership_billing_obligations o
        left join public.club_customers c on c.id=o.customer_id and c.organisation_id=o.organisation_id
        left join public.club_members staff_scope_member on staff_scope_member.organisation_id=o.organisation_id and staff_scope_member.user_id=o.user_id
        where o.organisation_id=p_organisation_id and o.state in ('failed','grace','retry_scheduled','overdue')
          and o.next_due_at>=now()-interval '7 days' and o.next_due_at<=now()
          and ((coalesce(c.preferred_location_id,staff_scope_member.preferred_location_id) is null
                and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
            or exists(select 1 from public.club_locations permitted_location
              where permitted_location.organisation_id=p_organisation_id and permitted_location.id=coalesce(c.preferred_location_id,staff_scope_member.preferred_location_id)
                and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
        order by o.id,o.next_due_at
      ) x
    ),'[]'::jsonb) else '[]'::jsonb end,
    'expired_cards',case when can_finance then coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',a.membership_id,'customer_id',a.customer_id,
        'display_name',c.display_name,'email',c.email,'state',a.provider_authority_state)
        order by c.display_name
      ) from public.club_membership_billing_arrangements a
      left join public.club_customers c on c.id=a.customer_id and c.organisation_id=a.organisation_id
      where a.organisation_id=p_organisation_id
        and a.payment_method_family='recurring_card' and a.provider_authority_state='expired'
        and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
          or exists(select 1 from public.club_locations permitted_location where permitted_location.organisation_id=p_organisation_id
            and permitted_location.id=c.preferred_location_id and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
    ),'[]'::jsonb) else '[]'::jsonb end,
    'expired_direct_debits',case when can_finance then coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',a.membership_id,'customer_id',a.customer_id,
        'display_name',c.display_name,'email',c.email,'state',a.provider_authority_state)
        order by c.display_name
      ) from public.club_membership_billing_arrangements a
      left join public.club_customers c on c.id=a.customer_id and c.organisation_id=a.organisation_id
      where a.organisation_id=p_organisation_id and a.payment_method_family='direct_debit'
        and a.provider_authority_state in ('cancelled','expired','failed','replaced')
        and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
          or exists(select 1 from public.club_locations permitted_location where permitted_location.organisation_id=p_organisation_id
            and permitted_location.id=c.preferred_location_id and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
    ),'[]'::jsonb) else '[]'::jsonb end,
    'expired_memberships',coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',m.id,'customer_id',c.id,
        'display_name',c.display_name,'email',c.email,'product_name',p.name,'ends_at',m.ends_at)
        order by m.ends_at
      ) from public.club_memberships m
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
      join public.club_customers c on c.organisation_id=m.organisation_id
        and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
      where m.organisation_id=p_organisation_id and m.status='active'
        and m.ends_at is not null and m.ends_at<=now()
        and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
          or exists(select 1 from public.club_locations permitted_location where permitted_location.organisation_id=p_organisation_id
            and permitted_location.id=c.preferred_location_id and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
    ),'[]'::jsonb),
    'new_customers',coalesce((
      select jsonb_agg(jsonb_build_object('customer_id',c.id,'display_name',c.display_name,
        'email',c.email,'created_at',c.created_at,'linked',c.user_id is not null)
        order by c.created_at desc
      ) from public.club_customers c
      where c.organisation_id=p_organisation_id and c.status='member' and c.created_at>=now()-interval '14 days'
        and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
          or exists(select 1 from public.club_locations permitted_location where permitted_location.organisation_id=p_organisation_id
            and permitted_location.id=c.preferred_location_id and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
    ),'[]'::jsonb),
    'unlinked_current_members',coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',m.id,'customer_id',c.id,
        'display_name',c.display_name,'email',c.email,'product_name',p.name,'ends_at',m.ends_at)
        order by c.display_name
      ) from public.club_memberships m
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
      join public.club_customers c on c.organisation_id=m.organisation_id
        and ((h.customer_id is not null and h.customer_id=c.id) or (h.user_id is not null and h.user_id=c.user_id))
      where m.organisation_id=p_organisation_id and m.status='active'
        and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()) and c.user_id is null
        and ((c.preferred_location_id is null and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
          or exists(select 1 from public.club_locations permitted_location where permitted_location.organisation_id=p_organisation_id
            and permitted_location.id=c.preferred_location_id and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
    ),'[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke all on function public.club_get_madhouse_operations_dashboard(uuid) from public,anon;
grant execute on function public.club_get_madhouse_operations_dashboard(uuid) to authenticated;

create or replace function public.club_reveal_existing_member_access_credentials(p_organisation_id uuid,p_customer_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog,public
as $$
declare
  k bytea;
  pin_value text;
  qr_value text;
  pin_id uuid;
  qr_id uuid;
  actor_role text;
begin
  if auth.uid() is null
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view')
     or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.link_account') then
    raise exception 'Access credential viewing is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_customers c where c.id=p_customer_id and c.organisation_id=p_organisation_id) then
    raise exception 'Member record is unavailable' using errcode='P0002';
  end if;
  select key_material into k from public.club_access_keyring where singleton=true;
  if k is null then raise exception 'Credential decryption is unavailable'; end if;
  select id,extensions.pgp_sym_decrypt(secret_ciphertext,encode(k,'hex')) into pin_id,pin_value
    from public.club_access_credentials where organisation_id=p_organisation_id and customer_id=p_customer_id
      and credential_type='pin' and permanent and status='active' and secret_ciphertext is not null
      and (valid_from is null or valid_from<=now()) and (valid_until is null or valid_until>now())
    order by created_at desc limit 1;
  select id,extensions.pgp_sym_decrypt(secret_ciphertext,encode(k,'hex')) into qr_id,qr_value
    from public.club_access_credentials where organisation_id=p_organisation_id and customer_id=p_customer_id
      and credential_type='qr' and permanent and status='active' and secret_ciphertext is not null
      and (valid_from is null or valid_from<=now()) and (valid_until is null or valid_until>now())
    order by created_at desc limit 1;
  select m.role into actor_role from public.club_members m
    where m.organisation_id=p_organisation_id and m.user_id=auth.uid() and m.active limit 1;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(p_organisation_id,auth.uid(),actor_role,'access.credentials_viewed','customer',p_customer_id,
      jsonb_build_object('pin_available',pin_id is not null,'qr_available',qr_id is not null));
  return jsonb_build_object('pin',pin_value,'qr',qr_value,'pin_available',pin_id is not null,'qr_available',qr_id is not null);
end;
$$;

revoke all on function public.club_reveal_existing_member_access_credentials(uuid,uuid) from public,anon;
grant execute on function public.club_reveal_existing_member_access_credentials(uuid,uuid) to authenticated;

do $$
begin
  if not has_function_privilege('authenticated','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or has_function_privilege('anon','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_reveal_existing_member_access_credentials(uuid,uuid)','execute') then
    raise exception 'Madhouse operations function grants failed postflight';
  end if;
  if not (select p.prosecdef and exists(select 1 from unnest(coalesce(p.proconfig,'{}')) as configs(cfg)
        where replace(cfg,' ','')='search_path=pg_catalog,public')
      from pg_proc p where p.oid='public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure)
     or not (select p.prosecdef and exists(select 1 from unnest(coalesce(p.proconfig,'{}')) as configs(cfg)
        where replace(cfg,' ','')='search_path=pg_catalog,public')
      from pg_proc p where p.oid='public.club_reveal_existing_member_access_credentials(uuid,uuid)'::regprocedure) then
    raise exception 'Madhouse operations function security configuration failed postflight';
  end if;
  if position('o.next_due_at>=now()-interval ''7 days'' and o.next_due_at<=now()' in pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure))=0
     or position('club_location_authorized(p_organisation_id,permitted_location.id)' in pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure))=0 then
    raise exception 'Seven-day arrears window or venue permission filtering failed postflight';
  end if;
end $$;

commit;
