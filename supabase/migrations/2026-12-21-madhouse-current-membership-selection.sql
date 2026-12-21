-- Prefer a member's currently eligible contract in Club summaries and access
-- facts. Older/expired contracts remain in history and are never modified.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_list_member_summaries(uuid)') is null
     or to_regprocedure('public.club_list_unlinked_membership_customers(uuid)') is null
     or to_regprocedure('public.club_list_member_directory_access_facts(uuid)') is null
     or to_regprocedure('public.club_evaluate_member_access(uuid,uuid,timestamp with time zone)') is null
     or to_regprocedure('public.club_capability_allowed(uuid,uuid,text)') is null then
    raise exception 'Current-membership selection prerequisites are missing';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='starts_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='ends_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_memberships' and column_name='created_at')
     or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_customers' and column_name='acceptance_test') then
    raise exception 'Current-membership selection schema is incompatible';
  end if;
end;
$preflight$;

create or replace function public.club_list_member_summaries(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_has_active_role(p_organisation_id,array['gym_staff','gym_admin','owner']) then
    raise exception 'Member directory is not permitted' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',m.id,'user_id',m.user_id,'customer_id',c.id,'role',m.role,'active',m.active,
      'display_name',coalesce(nullif(c.display_name,''),nullif(p.display_name,''),nullif(p.email,''),'Club member'),
      'email',coalesce(nullif(c.email,''),nullif(p.email,'')),
      'membership_name',history.product_name,'membership_status',history.status,'membership_ends_at',history.ends_at,
      'home_location',case when l.id is null then null else jsonb_build_object('id',l.id,'name',l.name) end,
      'access_state',(public.club_evaluate_member_access(p_organisation_id,m.user_id)->>'state')
    ) order by coalesce(nullif(c.display_name,''),nullif(p.display_name,''),nullif(p.email,''),'Club member'),m.created_at)
    from public.club_members m
    left join public.club_customers c on c.organisation_id=m.organisation_id and c.user_id=m.user_id
    left join public.profiles p on p.id=m.user_id
    left join public.club_locations l on l.id=m.preferred_location_id and l.organisation_id=m.organisation_id
    left join lateral (
      select product.name product_name,ms.status,ms.ends_at
      from public.club_memberships ms
      join public.club_products product on product.id=ms.product_id and product.organisation_id=ms.organisation_id
      join public.club_membership_holders h on h.membership_id=ms.id and h.organisation_id=ms.organisation_id
      left join public.club_customers hc on hc.id=h.customer_id and hc.organisation_id=h.organisation_id
      where ms.organisation_id=p_organisation_id
        and (h.user_id=m.user_id or hc.user_id=m.user_id or (c.id is not null and h.customer_id=c.id))
      order by (ms.status='active' and ms.starts_at<=now() and (ms.ends_at is null or ms.ends_at>now())) desc,
        case ms.status when 'active' then 0 when 'pending' then 1 when 'paused' then 2 when 'suspended' then 2 when 'expired' then 3 when 'cancelled' then 4 else 5 end,
        ms.starts_at desc,ms.created_at desc
      limit 1
    ) history on true
    where m.organisation_id=p_organisation_id and m.user_id is not null
      and not coalesce(c.acceptance_test,false)
      and exists(
        select 1 from public.club_memberships ms
        join public.club_membership_holders h on h.membership_id=ms.id and h.organisation_id=ms.organisation_id
        left join public.club_customers hc on hc.id=h.customer_id and hc.organisation_id=h.organisation_id
        where ms.organisation_id=m.organisation_id and (h.user_id=m.user_id or hc.user_id=m.user_id)
      )
  ),'[]'::jsonb);
end;
$$;

create or replace function public.club_list_unlinked_membership_customers(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member directory is not permitted' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',c.id,'user_id',c.user_id,'display_name',c.display_name,'email',c.email,'phone',c.phone,
      'membership_name',coalesce(history.product_name,source_offer.offer_name),
      'membership_status',history.status,
      'membership_ends_at',history.ends_at,
      'directory_status',case
        when history.status='active' and history.starts_at<=now() and (history.ends_at is null or history.ends_at>now()) then 'active'
        when history.status in ('expired','lapsed') or (history.ends_at is not null and history.ends_at<=now()) then 'lapsed'
        when history.status in ('cancelled','ended','former','inactive') then 'former'
        when history.status is null or history.status='pending' then 'pending_review'
        else history.status end,
      'home_location',case when loc.id is null then null else jsonb_build_object('id',loc.id,'name',loc.name) end,
      'source_membership_reference',source_offer.legacy_reference,
      'review_state',coalesce(review.review_state,'pending_review')
    ) order by c.display_name,c.created_at)
    from public.club_customers c
    left join public.club_locations loc on loc.id=c.preferred_location_id and loc.organisation_id=c.organisation_id
    left join lateral (
      select p.name product_name,m.status,m.starts_at,m.ends_at
      from public.club_membership_holders h
      join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      where h.organisation_id=p_organisation_id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
      order by (m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())) desc,
        case m.status when 'active' then 0 when 'pending' then 1 when 'paused' then 2 when 'suspended' then 2 when 'expired' then 3 when 'cancelled' then 4 else 5 end,
        m.starts_at desc,m.created_at desc
      limit 1
    ) history on true
    left join lateral (
      select r.id import_row_id,
        nullif(btrim(coalesce(r.normalized_values->>'membershipName',r.raw_values->>'membership_type',r.raw_values->>'membership',r.raw_values->>'package')),'') offer_name,
        nullif(btrim(coalesce(r.normalized_values->>'legacyReference',r.raw_values->>'legacy_member_reference',r.raw_values->>'member_number',r.raw_values->>'member_id',r.raw_values->>'member id')),'') legacy_reference
      from public.club_member_import_rows r
      where r.organisation_id=c.organisation_id and r.imported_customer_id=c.id
      order by r.updated_at desc limit 1
    ) source_offer on true
    left join public.club_legacy_membership_review review on review.organisation_id=c.organisation_id and review.import_row_id=source_offer.import_row_id
    where c.organisation_id=p_organisation_id and not coalesce(c.acceptance_test,false)
      and (source_offer.import_row_id is not null or history.status is not null)
      and not exists(
        select 1 from public.club_members m
        where m.organisation_id=c.organisation_id and m.user_id=c.user_id
          and exists(select 1 from public.club_memberships member_row
            join public.club_membership_holders holder on holder.membership_id=member_row.id and holder.organisation_id=member_row.organisation_id
            where member_row.organisation_id=m.organisation_id and (holder.user_id=m.user_id or holder.customer_id=c.id))
      )
  ),'[]'::jsonb);
end;
$$;

create or replace function public.club_list_member_directory_access_facts(p_organisation_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,auth as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'members.view') then
    raise exception 'Member directory is not permitted' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'customer_id',c.id,
    'membership_active',coalesce(m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()),false),
    'r12_linked',c.user_id is not null,
    'account_verified',coalesce(verified.ok,false),
    'credential_issued',coalesce(credentials.ok,false),
    'access_eligible',coalesce(m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())
      and projection.access_allowed and (projection.valid_from is null or projection.valid_from<=now())
      and (projection.valid_until is null or projection.valid_until>now())
      and coalesce((safety.facts->>'blocked')::boolean,false)=false
      and public.club_membership_access_window_allows(m.id,now())
      and c.user_id is not null and coalesce(verified.ok,false),false)
  ) order by c.id),'[]'::jsonb) into result
  from public.club_customers c
  left join lateral (
    select m.id,m.status,m.starts_at,m.ends_at from public.club_membership_holders h
    join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
    where h.organisation_id=p_organisation_id and (h.customer_id=c.id or (c.user_id is not null and h.user_id=c.user_id))
    order by (m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())) desc,
      case m.status when 'active' then 0 when 'pending' then 1 when 'paused' then 2 when 'suspended' then 2 when 'expired' then 3 when 'cancelled' then 4 else 5 end,
      m.starts_at desc,m.created_at desc
    limit 1
  ) m on true
  left join public.club_member_access_projection projection on projection.organisation_id=c.organisation_id and projection.customer_id=c.id
  left join lateral (select public.club_access_safety_facts(p_organisation_id,c.id,null,now()) facts)
    safety on m.id is not null and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()) and projection.access_allowed
  left join lateral (select exists(select 1 from auth.users u where u.id=c.user_id and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) ok) verified on true
  left join lateral (select exists(select 1 from public.club_access_credentials ac where ac.organisation_id=c.organisation_id and ac.customer_id=c.id and ac.status='active'
    and (ac.valid_from is null or ac.valid_from<=now()) and (ac.valid_until is null or ac.valid_until>now())
    and (ac.credential_type='qr' or (ac.credential_type='pin' and ac.pin_length=6))) ok) credentials on true
  where c.organisation_id=p_organisation_id and not coalesce(c.acceptance_test,false);
  return result;
end;
$$;

revoke all on function public.club_list_member_summaries(uuid),public.club_list_unlinked_membership_customers(uuid),public.club_list_member_directory_access_facts(uuid) from public,anon,authenticated;
grant execute on function public.club_list_member_summaries(uuid),public.club_list_unlinked_membership_customers(uuid),public.club_list_member_directory_access_facts(uuid) to authenticated;

do $postflight$
declare summary_def text; unlinked_def text; access_def text;
begin
  select pg_get_functiondef('public.club_list_member_summaries(uuid)'::regprocedure),
    pg_get_functiondef('public.club_list_unlinked_membership_customers(uuid)'::regprocedure),
    pg_get_functiondef('public.club_list_member_directory_access_facts(uuid)'::regprocedure)
    into summary_def,unlinked_def,access_def;
  if position('ms.ends_at is null or ms.ends_at>now()' in summary_def)=0
     or position('m.ends_at is null or m.ends_at>now()' in unlinked_def)=0
     or position('m.ends_at is null or m.ends_at>now()' in access_def)=0
     or position('ms.starts_at<=now()' in summary_def)=0
     or position('m.starts_at<=now()' in unlinked_def)=0
     or position('m.starts_at<=now()' in access_def)=0 then
    raise exception 'Current-membership priority was not installed in every summary';
  end if;
  if has_function_privilege('anon','public.club_list_member_summaries(uuid)','execute')
     or has_function_privilege('anon','public.club_list_unlinked_membership_customers(uuid)','execute')
     or has_function_privilege('anon','public.club_list_member_directory_access_facts(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_list_member_summaries(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_list_unlinked_membership_customers(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_list_member_directory_access_facts(uuid)','execute') then
    raise exception 'Current-membership summary permissions were not preserved';
  end if;
end;
$postflight$;

commit;
