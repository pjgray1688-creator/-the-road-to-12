begin;
do $$ begin
 if to_regclass('public.club_member_import_rows') is null or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_member_import_rows' and column_name='imported_customer_id') then raise exception 'Operations alert prerequisites are missing'; end if;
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
          and ((coalesce(c.preferred_location_id,staff_scope_member.preferred_location_id) is null
                and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
            or exists(select 1 from public.club_locations permitted_location
              where permitted_location.organisation_id=p_organisation_id and permitted_location.id=coalesce(c.preferred_location_id,staff_scope_member.preferred_location_id)
                and permitted_location.active and public.club_location_authorized(p_organisation_id,permitted_location.id)))
        order by o.id,o.next_due_at
      ) x
    ),'[]'::jsonb) else '[]'::jsonb end,
    'recent_arrears',case when can_finance then coalesce((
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
        where o.organisation_id=p_organisation_id and o.state='overdue'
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
        and m.ends_at is not null and m.ends_at<=now() and m.ends_at>=now()-interval '30 days'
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
        and not exists(select 1 from public.club_member_import_rows imported where imported.organisation_id=c.organisation_id and imported.imported_customer_id=c.id)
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
alter function public.club_get_madhouse_operations_dashboard(uuid) owner to postgres;
revoke all on function public.club_get_madhouse_operations_dashboard(uuid) from public,anon;
grant execute on function public.club_get_madhouse_operations_dashboard(uuid) to authenticated;
do $$ begin
 if position('imported.imported_customer_id=c.id' in pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure))=0 or position($needle$interval '30 days'$needle$ in pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure))=0 or position('recent_arrears' in pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure))=0 then raise exception 'Operational alert postflight failed'; end if;
end $$;
commit;
