-- Verified activation drives sales reporting; each covered person is listed,
-- while the dashboard summary counts distinct memberships.
begin;
set local lock_timeout='5s';

create or replace function public.club_list_madhouse_recent_membership_sales(
  p_organisation_id uuid,p_location_id uuid default null,p_limit integer default 100
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Membership sales view is not permitted' using errcode='42501';
  end if;
  if p_location_id is not null and not public.club_location_authorized(p_organisation_id,p_location_id) then
    raise exception 'Venue access is not permitted' using errcode='42501';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and lower(slug)='madhouse-gym') then
    raise exception 'This dashboard is limited to Madhouse Gym' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at desc,s.display_name),'[]'::jsonb) into result
  from (
    select m.id as membership_id,holder_customer.id as customer_id,holder_customer.display_name,p.name as product_name,
      m.status,m.starts_at,m.ends_at,j.completed_at as created_at,location.name as venue_name,
      coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id) as location_id
    from public.club_memberships m
    join public.club_membership_join_requests j on j.membership_id=m.id and j.organisation_id=m.organisation_id
      and j.status in ('active','completed') and j.payment_state in ('confirmed','not_required') and j.completed_at is not null
    join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
    join public.club_customers payer on payer.id=j.customer_id and payer.organisation_id=m.organisation_id
    join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id
      and (h.customer_id is not null or h.user_id is not null)
    join public.club_customers holder_customer on holder_customer.organisation_id=h.organisation_id
      and (holder_customer.id=h.customer_id or (h.user_id is not null and holder_customer.user_id=h.user_id))
    left join public.club_members staff_scope on staff_scope.organisation_id=m.organisation_id and staff_scope.user_id=h.user_id
    left join public.club_locations location on location.id=coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id) and location.organisation_id=m.organisation_id
    where m.organisation_id=p_organisation_id and m.status='active'
      and p.kind='membership' and lower(p.name) not like '%pass%' and coalesce(p.duration_days,0) not in (1,7)
      and m.source in ('purchase','member_join') and m.assignment_idempotency_key='join:'||j.id
      and m.import_batch_id is null and m.import_row_id is null
      and m.acceptance_test is not true and payer.acceptance_test is not true and holder_customer.acceptance_test is not true
      and j.completed_at>=now()-interval '7 days' and j.completed_at<=now()
      and (p_location_id is null or coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id)=p_location_id)
      and ((coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id) is null
          and public.club_has_active_role(p_organisation_id,array['owner','gym_admin']))
        or (coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id) is not null
          and public.club_location_authorized(p_organisation_id,coalesce(j.location_id,payer.preferred_location_id,staff_scope.preferred_location_id))))
    order by j.completed_at desc,holder_customer.display_name
    limit greatest(1,least(coalesce(p_limit,100),250))
  ) s;
  return result;
end $$;
revoke all on function public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer) from public,anon;
grant execute on function public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer) to authenticated;

-- Correct status only for a confirmed, active new sale; do not touch imports.
update public.club_customers customer set status='member',updated_at=now()
from public.club_membership_join_requests request
join public.club_memberships membership on membership.id=request.membership_id and membership.organisation_id=request.organisation_id
join public.club_products product on product.id=membership.product_id and product.organisation_id=membership.organisation_id
where customer.organisation_id=request.organisation_id and customer.id=request.customer_id and customer.status='customer'
  and request.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
  and request.status in ('active','completed') and request.payment_state in ('confirmed','not_required')
  and membership.status='active' and membership.source in ('purchase','member_join')
  and membership.assignment_idempotency_key='join:'||request.id and membership.import_batch_id is null and membership.import_row_id is null
  and membership.acceptance_test is not true and customer.acceptance_test is not true
  and product.kind='membership' and lower(product.name) not like '%pass%' and coalesce(product.duration_days,0) not in (1,7);

do $activation_patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure) into definition;
  needle:='update public.club_membership_join_requests set membership_id=m.id,status=''active'',payment_state=''confirmed'',paid_through_at=coalesce(v_end,v_next),completed_at=coalesce(completed_at,now()),last_activity_at=now(),updated_at=now() where id=r.id returning * into r;';
  replacement:=needle||$q$ if r.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and r.payment_state='confirmed'
    and exists(select 1 from public.club_memberships membership join public.club_products product
      on product.id=membership.product_id and product.organisation_id=membership.organisation_id
      where membership.id=r.membership_id and membership.organisation_id=r.organisation_id and membership.status='active'
        and membership.source in ('purchase','member_join') and membership.assignment_idempotency_key='join:'||r.id
        and membership.import_batch_id is null and membership.import_row_id is null
        and membership.acceptance_test is not true and product.kind='membership'
        and lower(product.name) not like '%pass%' and coalesce(product.duration_days,0) not in (1,7)) then
      update public.club_customers set status='member',updated_at=now() where id=r.customer_id and organisation_id=r.organisation_id;
    end if;$q$;
  if position(replacement in definition)=0 then if position(needle in definition)=0 then raise exception 'Stripe join activation completion changed'; end if; definition:=replace(definition,needle,replacement); end if;
  execute definition;
  select pg_get_functiondef('public.club_record_join_provider_event(uuid,text,text,text,integer,text,timestamptz)'::regprocedure) into definition;
  needle:='update public.club_membership_join_requests set membership_id=m.id,status=''active'',payment_state=''confirmed'',paid_through_at=v_end,completed_at=now(),last_activity_at=now(),updated_at=now() where id=r.id returning * into r;';
  replacement:=needle||$q$ if r.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and r.payment_state='confirmed'
    and exists(select 1 from public.club_memberships membership join public.club_products product
      on product.id=membership.product_id and product.organisation_id=membership.organisation_id
      where membership.id=r.membership_id and membership.organisation_id=r.organisation_id and membership.status='active'
        and membership.source in ('purchase','member_join') and membership.assignment_idempotency_key='join:'||r.id
        and membership.import_batch_id is null and membership.import_row_id is null
        and membership.acceptance_test is not true and product.kind='membership'
        and lower(product.name) not like '%pass%' and coalesce(product.duration_days,0) not in (1,7)) then
      update public.club_customers set status='member',updated_at=now() where id=r.customer_id and organisation_id=r.organisation_id;
    end if;$q$;
  if position(replacement in definition)=0 then if position(needle in definition)=0 then raise exception 'Direct Debit join activation completion changed'; end if; definition:=replace(definition,needle,replacement); end if;
  execute definition;
end;
$activation_patch$;

do $postflight$
declare definition text; stripe_definition text; gocardless_definition text;
begin
  select pg_get_functiondef('public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)'::regprocedure) into definition;
  select pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure) into stripe_definition;
  select pg_get_functiondef('public.club_record_join_provider_event(uuid,text,text,text,integer,text,timestamptz)'::regprocedure) into gocardless_definition;
  if position('holder_customer.display_name' in definition)=0 or position('p_location_id is null' in definition)=0
    or position('payer.acceptance_test is not true' in definition)=0
    or position('club_location_authorized' in definition)=0
    or position('assignment_idempotency_key=''join:''||j.id' in definition)=0
    or position('product.kind=''membership''' in definition)=0
    or position('duration_days,0) not in (1,7)' in definition)=0
    or position('membership.import_batch_id is null' in definition)=0
    or position('r.organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid' in stripe_definition)=0
    or position('r.organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid' in gocardless_definition)=0
    or position('membership.status=''active''' in stripe_definition)=0
    or position('product.kind=''membership''' in stripe_definition)=0
    or position('product.kind=''membership''' in gocardless_definition)=0
    or position('product.name) not like ''%pass%''' in stripe_definition)=0
    or position('product.name) not like ''%pass%''' in gocardless_definition)=0
    or not has_function_privilege('authenticated','public.club_list_madhouse_recent_membership_sales(uuid,uuid,integer)','execute') then
    raise exception 'Activated-holder sales postflight failed';
  end if;
end;
$postflight$;
commit;
