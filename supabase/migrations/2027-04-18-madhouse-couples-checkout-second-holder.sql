-- Couples checkout retains one contract/payment while creating the second
-- person as an independent customer and membership holder.
begin;
set local lock_timeout='5s';

create table if not exists public.club_madhouse_join_coparticipants (
  join_request_id uuid primary key,
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  first_name text not null check(length(btrim(first_name)) between 1 and 80),
  last_name text not null check(length(btrim(last_name)) between 1 and 80),
  normalized_email text not null check(length(normalized_email) between 3 and 254),
  phone text not null check(length(btrim(phone)) between 7 and 40),
  terms_version text not null, terms_sha256 text not null check(terms_sha256 ~ '^[0-9a-f]{64}$'),
  privacy_notice_url text not null, screening_version_id uuid not null, declaration_version_id uuid not null,
  consent_attested_by uuid not null references auth.users(id) on delete restrict,
  consent_attested_at timestamptz not null default now(), screening_completed_at timestamptz not null,
  customer_id uuid, state text not null default 'ready' check(state in ('ready','holder_created','needs_staff_review')),
  review_reason text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key(join_request_id,organisation_id) references public.club_membership_join_requests(id,organisation_id) on delete restrict,
  foreign key(customer_id,organisation_id) references public.club_customers(id,organisation_id) on delete restrict
);
alter table public.club_madhouse_join_coparticipants enable row level security;
revoke all on public.club_madhouse_join_coparticipants from public,anon,authenticated;
grant select,insert,update on public.club_madhouse_join_coparticipants to service_role;

create or replace function public.club_save_madhouse_join_coparticipant(
  p_join_request_id uuid,p_first_name text,p_last_name text,p_email text,p_phone text,
  p_terms_version text,p_terms_sha256 text,p_privacy_notice_url text,p_screening_version_id uuid,
  p_declaration_version_id uuid,p_consent_attested boolean,p_screening_completed boolean,
  p_screening_answers jsonb,p_advice_acknowledged boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; product_name text; payer_email text; prior public.club_madhouse_join_coparticipants%rowtype;
begin
  if auth.uid() is null or p_consent_attested is not true or p_screening_completed is not true then raise exception 'Second member consent and screening are required' using errcode='22023'; end if;
  select * into r from public.club_membership_join_requests where id=p_join_request_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and user_id=auth.uid() for update;
  if not found then raise exception 'Couples join request is unavailable' using errcode='42501'; end if;
  select p.name,c.email into product_name,payer_email from public.club_products p join public.club_customers c on c.id=r.customer_id and c.organisation_id=r.organisation_id where p.id=r.product_id and p.organisation_id=r.organisation_id;
  if lower(coalesce(product_name,''))<>'couples membership' then raise exception 'This is not a Couples Membership request' using errcode='22023'; end if;
  if r.status in ('active','completed','cancelled') or r.payment_state='confirmed' then raise exception 'Checkout has settled; staff completion is required' using errcode='40001'; end if;
  if length(btrim(coalesce(p_first_name,''))) not between 1 and 80 or length(btrim(coalesce(p_last_name,''))) not between 1 and 80
    or lower(btrim(coalesce(p_email,''))) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(btrim(coalesce(p_phone,''))) not between 7 and 40
    or lower(btrim(p_email))=lower(btrim(coalesce(payer_email,''))) then raise exception 'Second member details must identify a separate person' using errcode='22023'; end if;
  if p_terms_version is null or p_terms_sha256 !~ '^[0-9a-f]{64}$' or p_privacy_notice_url !~ '^https://[^[:space:]]+$'
    or not exists(select 1 from public.club_madhouse_health_screening_versions where id=p_screening_version_id and organisation_id=r.organisation_id and status='published' and approved_at is not null)
    or not exists(select 1 from public.club_join_health_declaration_versions where id=p_declaration_version_id and organisation_id=r.organisation_id and status='published' and approved_at is not null) then
    raise exception 'Current agreement or health documents are unavailable' using errcode='22023'; end if;
  if jsonb_typeof(p_screening_answers)<>'object'
    or (select count(*) from jsonb_object_keys(p_screening_answers))<>(select jsonb_array_length(questions) from public.club_madhouse_health_screening_versions where id=p_screening_version_id and organisation_id=r.organisation_id)
    or exists(select 1 from jsonb_array_elements((select questions from public.club_madhouse_health_screening_versions where id=p_screening_version_id and organisation_id=r.organisation_id)) question
      where coalesce(p_screening_answers->>(question->>'key'),'') not in ('yes','no','unsure'))
    or (exists(select 1 from jsonb_each_text(p_screening_answers) answer where answer.value not in ('yes','no','unsure')))
    or (exists(select 1 from jsonb_each_text(p_screening_answers) answer where answer.value in ('yes','unsure')) and p_advice_acknowledged is not true) then
    raise exception 'Second member screening answers or advice acknowledgement are incomplete' using errcode='22023'; end if;
  select * into prior from public.club_madhouse_join_coparticipants where join_request_id=r.id for update;
  if found and prior.state='holder_created' then return jsonb_build_object('saved',true,'state',prior.state); end if;
  insert into public.club_madhouse_join_coparticipants(join_request_id,organisation_id,first_name,last_name,normalized_email,phone,terms_version,terms_sha256,
    privacy_notice_url,screening_version_id,declaration_version_id,consent_attested_by,screening_completed_at)
  values(r.id,r.organisation_id,btrim(p_first_name),btrim(p_last_name),lower(btrim(p_email)),btrim(p_phone),btrim(p_terms_version),p_terms_sha256,
    btrim(p_privacy_notice_url),p_screening_version_id,p_declaration_version_id,auth.uid(),now())
  on conflict(join_request_id) do update set first_name=excluded.first_name,last_name=excluded.last_name,normalized_email=excluded.normalized_email,
    phone=excluded.phone,terms_version=excluded.terms_version,terms_sha256=excluded.terms_sha256,privacy_notice_url=excluded.privacy_notice_url,
    screening_version_id=excluded.screening_version_id,declaration_version_id=excluded.declaration_version_id,consent_attested_by=excluded.consent_attested_by,
    consent_attested_at=now(),screening_completed_at=now(),state='ready',review_reason=null,updated_at=now();
  return jsonb_build_object('saved',true,'state','ready');
end $$;
revoke all on function public.club_save_madhouse_join_coparticipant(uuid,text,text,text,text,text,text,text,uuid,uuid,boolean,boolean,jsonb,boolean) from public,anon;
grant execute on function public.club_save_madhouse_join_coparticipant(uuid,text,text,text,text,text,text,text,uuid,uuid,boolean,boolean,jsonb,boolean) to authenticated;

create or replace function public.club_madhouse_materialize_join_coparticipant(p_request_id uuid,p_membership_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; a public.club_madhouse_join_coparticipants%rowtype; c public.club_customers%rowtype; matches integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  select * into r from public.club_membership_join_requests where id=p_request_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and membership_id=p_membership_id;
  if not found then raise exception 'Paid couples join does not match membership' using errcode='23514'; end if;
  select * into a from public.club_madhouse_join_coparticipants where join_request_id=r.id and organisation_id=r.organisation_id for update;
  if not found then return jsonb_build_object('state','no_second_applicant'); end if;
  if a.state='holder_created' and a.customer_id is not null then return jsonb_build_object('state',a.state,'customer_id',a.customer_id); end if;
  perform pg_advisory_xact_lock(hashtextextended('madhouse-couple:'||r.organisation_id::text||':'||a.normalized_email,0));
  select count(*) into matches from public.club_customers where organisation_id=r.organisation_id and lower(btrim(coalesce(email,'')))=a.normalized_email;
  if matches>1 then update public.club_madhouse_join_coparticipants set state='needs_staff_review',review_reason='Duplicate current customer email',updated_at=now() where join_request_id=r.id; return jsonb_build_object('state','needs_staff_review'); end if;
  if matches=1 then
    select * into c from public.club_customers where organisation_id=r.organisation_id and lower(btrim(coalesce(email,'')))=a.normalized_email for update;
    if c.id=r.customer_id then raise exception 'Second applicant duplicates payer customer' using errcode='23505'; end if;
  else
    insert into public.club_customers(organisation_id,display_name,email,phone,status,preferred_location_id)
      values(r.organisation_id,concat_ws(' ',a.first_name,a.last_name),a.normalized_email,a.phone,'member',r.location_id) returning * into c;
  end if;
  if not exists(select 1 from public.club_membership_holders holder where holder.organisation_id=r.organisation_id and holder.membership_id=p_membership_id
      and (holder.customer_id=c.id or (c.user_id is not null and holder.user_id=c.user_id)))
    and (select count(*) from public.club_membership_holders holder where holder.organisation_id=r.organisation_id and holder.membership_id=p_membership_id)>=2 then
    update public.club_madhouse_join_coparticipants set state='needs_staff_review',review_reason='Couples membership already has its two permitted holders',updated_at=now() where join_request_id=r.id;
    return jsonb_build_object('state','needs_staff_review');
  end if;
  if c.user_id is null then
    insert into public.club_membership_holders(id,membership_id,organisation_id,customer_id,user_id) values(gen_random_uuid(),p_membership_id,r.organisation_id,c.id,null) on conflict do nothing;
  else
    insert into public.club_membership_holders(id,membership_id,organisation_id,customer_id,user_id) values(gen_random_uuid(),p_membership_id,r.organisation_id,null,c.user_id) on conflict do nothing;
    insert into public.club_entitlement_grants(user_id,organisation_id,membership_id,entitlement_key,scope,location_ids,allowance_quantity,allowance_period,discount_percent,discount_period,discount_max_uses,starts_at,ends_at,source)
      select c.user_id,r.organisation_id,m.id,e.entitlement_key,e.scope,coalesce(e.location_ids,'{}'),e.allowance_quantity,e.allowance_period,e.discount_percent,e.discount_period,e.discount_max_uses,m.starts_at,m.ends_at,m.source
      from public.club_memberships m join public.club_product_entitlements e on e.organisation_id=m.organisation_id and e.product_id=m.product_id
      where m.id=p_membership_id and not exists(select 1 from public.club_entitlement_grants g where g.organisation_id=r.organisation_id and g.membership_id=m.id and g.user_id=c.user_id and g.entitlement_key=e.entitlement_key);
  end if;
  update public.club_customers set status='member',updated_at=now()
    where id=c.id and organisation_id=r.organisation_id and status='customer';
  update public.club_madhouse_join_coparticipants set customer_id=c.id,state='holder_created',review_reason=null,updated_at=now() where join_request_id=r.id;
  insert into public.club_membership_shared_contracts(membership_id,organisation_id,arrangement_kind,responsible_payer_customer_id,
    paid_through_date,agreed_amount_minor,currency,frequency,billing_state,terms_set_by,terms_set_at,imported,provider_reconciliation_state)
  select m.id,r.organisation_id,'couple',r.customer_id,coalesce((arrangement.coverage_paid_through_at at time zone 'Europe/London')::date-1,(arrangement.initial_paid_through_at at time zone 'Europe/London')::date-1,(arrangement.next_due_at at time zone 'Europe/London')::date-1,r.paid_through_at::date-1,m.ends_at::date-1),
    coalesce(arrangement.amount_minor,product.price_minor),coalesce(arrangement.currency,product.currency),coalesce(arrangement.frequency,'monthly'),'active',r.user_id,now(),false,'not_required'
  from public.club_memberships m join public.club_products product on product.id=m.product_id and product.organisation_id=m.organisation_id
  left join public.club_membership_billing_arrangements arrangement on arrangement.organisation_id=m.organisation_id and arrangement.membership_id=m.id
  where m.id=p_membership_id and m.organisation_id=r.organisation_id and product.name='Couples Membership'
  on conflict(membership_id) do nothing;
  perform public.club_refresh_customer_access_projection(r.organisation_id,c.id);
  perform public.club_ensure_person_access_credentials(r.organisation_id,c.id);
  return jsonb_build_object('state','holder_created','customer_id',c.id,'already_linked',c.user_id is not null);
end $$;
revoke all on function public.club_madhouse_materialize_join_coparticipant(uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_madhouse_materialize_join_coparticipant(uuid,uuid) to service_role;

do $activation_patch$
declare d text; needle text; replacement text;
begin
  select pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure) into d;
  needle:='update public.club_membership_join_requests set membership_id=m.id,status=''active'',payment_state=''confirmed'',paid_through_at=coalesce(v_end,v_next),completed_at=coalesce(completed_at,now()),last_activity_at=now(),updated_at=now() where id=r.id returning * into r;';
  replacement:=needle||$q$ if r.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and exists(select 1 from public.club_products product join public.club_membership_product_rules rule
      on rule.organisation_id=product.organisation_id and rule.product_id=product.id and rule.shared_membership and rule.maximum_holders=2
      where product.organisation_id=r.organisation_id and product.id=r.product_id and product.kind='membership'
        and product.name='Couples Membership' and coalesce(product.duration_days,0) not in (1,7)) then
      perform public.club_madhouse_materialize_join_coparticipant(r.id,m.id);
    end if;$q$;
  if position(replacement in d)=0 then if position(needle in d)=0 then raise exception 'Stripe join completion changed'; end if; d:=replace(d,needle,replacement); end if;
  execute d;
  select pg_get_functiondef('public.club_record_join_provider_event(uuid,text,text,text,integer,text,timestamptz)'::regprocedure) into d;
  needle:='update public.club_membership_join_requests set membership_id=m.id,status=''active'',payment_state=''confirmed'',paid_through_at=v_end,completed_at=now(),last_activity_at=now(),updated_at=now() where id=r.id returning * into r;';
  replacement:=needle||$q$ if r.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and exists(select 1 from public.club_products product join public.club_membership_product_rules rule
      on rule.organisation_id=product.organisation_id and rule.product_id=product.id and rule.shared_membership and rule.maximum_holders=2
      where product.organisation_id=r.organisation_id and product.id=r.product_id and product.kind='membership'
        and product.name='Couples Membership' and coalesce(product.duration_days,0) not in (1,7)) then
      perform public.club_madhouse_materialize_join_coparticipant(r.id,m.id);
    end if;$q$;
  if position(replacement in d)=0 then if position(needle in d)=0 then raise exception 'Direct Debit join completion changed'; end if; d:=replace(d,needle,replacement); end if;
  execute d;
end;
$activation_patch$;

do $activation_postflight$
declare stripe_definition text; gocardless_definition text; stripe_update integer; stripe_materialize integer; gc_update integer; gc_materialize integer;
begin
  select pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure) into stripe_definition;
  select pg_get_functiondef('public.club_record_join_provider_event(uuid,text,text,text,integer,text,timestamptz)'::regprocedure) into gocardless_definition;
  stripe_update:=position('paid_through_at=coalesce(v_end,v_next)' in stripe_definition);
  stripe_materialize:=position('perform public.club_madhouse_materialize_join_coparticipant(r.id,m.id)' in stripe_definition);
  gc_update:=position('paid_through_at=v_end' in gocardless_definition);
  gc_materialize:=position('perform public.club_madhouse_materialize_join_coparticipant(r.id,m.id)' in gocardless_definition);
  if stripe_update=0 or stripe_materialize<=stripe_update or gc_update=0 or gc_materialize<=gc_update
    or position('r.organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid' in stripe_definition)=0
    or position('product.name=''Couples Membership''' in stripe_definition)=0
    or position('r.organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid' in gocardless_definition)=0
    or position('product.name=''Couples Membership''' in gocardless_definition)=0 then
    raise exception 'Paid Couples holder activation is not gated after confirmed membership activation';
  end if;
end;
$activation_postflight$;

create or replace function public.club_get_madhouse_join_coparticipant_invitation_target(p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare a public.club_madhouse_join_coparticipants%rowtype; c public.club_customers%rowtype;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  select * into a from public.club_madhouse_join_coparticipants where join_request_id=p_request_id and state='holder_created';
  if not found or a.customer_id is null then return jsonb_build_object('state',coalesce(a.state,'not_found')); end if;
  select * into c from public.club_customers where id=a.customer_id and organisation_id=a.organisation_id;
  return jsonb_build_object('state',case when c.user_id is null then 'invitation_required' else 'already_linked' end,'customer_id',c.id);
end $$;
revoke all on function public.club_get_madhouse_join_coparticipant_invitation_target(uuid) from public,anon,authenticated;
grant execute on function public.club_get_madhouse_join_coparticipant_invitation_target(uuid) to service_role;

create or replace function public.club_queue_madhouse_paid_couple_invitation(p_request_id uuid,p_invitation_id uuid,p_token_hash text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_membership_join_requests%rowtype; a public.club_madhouse_join_coparticipants%rowtype; c public.club_customers%rowtype; existing_id uuid; org_name text;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service access required' using errcode='42501'; end if;
  if p_invitation_id is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invitation token metadata is invalid' using errcode='22023'; end if;
  select * into r from public.club_membership_join_requests where id=p_request_id and organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid and status in ('active','completed');
  if not found or r.membership_id is null then raise exception 'Paid Couples membership is not active' using errcode='42501'; end if;
  select * into a from public.club_madhouse_join_coparticipants where join_request_id=r.id and state='holder_created' for update;
  if not found or a.customer_id is null then return jsonb_build_object('queued',false,'state',coalesce(a.state,'not_found')); end if;
  select * into c from public.club_customers where id=a.customer_id and organisation_id=r.organisation_id for update;
  if not found or c.user_id is not null then return jsonb_build_object('queued',false,'state','already_linked'); end if;
  if public.club_madhouse_member_activation_candidate_state(c.id)<>'eligible' then return jsonb_build_object('queued',false,'state','needs_staff_review'); end if;
  select id into existing_id from public.club_madhouse_member_activation_invitations where organisation_id=r.organisation_id and customer_id=c.id and status in ('queued','sent') and expires_at>now() limit 1;
  if existing_id is not null then return jsonb_build_object('queued',false,'state','already_queued','invitation_id',existing_id); end if;
  select name into strict org_name from public.club_organisations where id=r.organisation_id;
  insert into public.club_madhouse_member_activation_invitations(id,organisation_id,customer_id,invited_email,token_hash,status,expires_at,created_by)
    values(p_invitation_id,r.organisation_id,c.id,lower(btrim(c.email)),p_token_hash,'queued',now()+interval '7 days',r.user_id);
  insert into public.club_member_notification_intents(organisation_id,user_id,target_email,category,template_key,state,idempotency_key,not_before,sender_purpose,payload,related_type,related_id)
    values(r.organisation_id,null,lower(btrim(c.email)),'member_service','madhouse_member_invitation','pending','madhouse-member-activation:'||p_invitation_id,now(),'members',
      jsonb_build_object('invitationId',p_invitation_id,'name',c.display_name,'organisationName',org_name),'madhouse_member_activation_invitation',p_invitation_id);
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    values(r.organisation_id,r.user_id,'member','member.activation_invitation_queued','customer',c.id,jsonb_build_object('source','paid_couples_checkout','invitation_id',p_invitation_id));
  return jsonb_build_object('queued',true,'state','queued','invitation_id',p_invitation_id);
end $$;
revoke all on function public.club_queue_madhouse_paid_couple_invitation(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.club_queue_madhouse_paid_couple_invitation(uuid,uuid,text) to service_role;

commit;
