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
        where o.organisation_id=p_organisation_id and o.state in ('failed','grace','retry_scheduled','overdue')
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
    ),'[]'::jsonb) else '[]'::jsonb end,
    'expired_direct_debits',case when can_finance then coalesce((
      select jsonb_agg(jsonb_build_object('membership_id',a.membership_id,'customer_id',a.customer_id,
        'display_name',c.display_name,'email',c.email,'state',a.provider_authority_state)
        order by c.display_name
      ) from public.club_membership_billing_arrangements a
      left join public.club_customers c on c.id=a.customer_id and c.organisation_id=a.organisation_id
      where a.organisation_id=p_organisation_id and a.payment_method_family='direct_debit'
        and a.provider_authority_state in ('cancelled','expired','failed','replaced')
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
    ),'[]'::jsonb),
    'new_customers',coalesce((
      select jsonb_agg(jsonb_build_object('customer_id',c.id,'display_name',c.display_name,
        'email',c.email,'created_at',c.created_at,'linked',c.user_id is not null)
        order by c.created_at desc
      ) from public.club_customers c
      where c.organisation_id=p_organisation_id and c.status='member' and c.created_at>=now()-interval '14 days'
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
end $$;

commit;
