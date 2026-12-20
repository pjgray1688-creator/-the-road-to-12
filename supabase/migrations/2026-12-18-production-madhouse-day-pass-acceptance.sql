-- Bounded Production Day Pass acceptance for one authorised R12 account.
-- The general Madhouse joining flag and club_organisations.member_joinable stay
-- false. This migration creates no customer, invitation, payment or provider
-- object. The separate operator SQL must open the short acceptance window.
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
select pg_advisory_xact_lock(hashtextextended('r12-madhouse-day-pass-acceptance-v1',0));

do $preflight$
begin
  if to_regclass('public.club_madhouse_acceptance_control') is null
     or to_regclass('public.club_madhouse_acceptance_recipients') is null
     or to_regclass('public.club_customers') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_entitlement_grants') is null
     or to_regclass('public.club_product_entitlements') is null
     or to_regprocedure('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)') is null
     or to_regprocedure('public.club_start_madhouse_public_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text,text)') is null
     or to_regprocedure('public.club_activate_verified_stripe_join(uuid)') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_customer()') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_membership()') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_entitlement()') is null
     or to_regprocedure('public.club_guard_madhouse_acceptance_access_credential()') is null then
    raise exception 'Controlled Day Pass acceptance prerequisites are missing';
  end if;
  if to_regprocedure('public.club_refresh_holder_access_projection()') is null
     or to_regprocedure('public.club_refresh_grant_access_projection()') is null
     or to_regprocedure('public.club_ensure_person_access_credentials(uuid,uuid)') is null
     or to_regprocedure('public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)') is null
     or not exists(select 1 from pg_trigger where tgrelid='public.club_access_credentials'::regclass and tgname='club_guard_madhouse_acceptance_access_credential' and tgfoid='public.club_guard_madhouse_acceptance_access_credential()'::regprocedure and not tgisinternal) then
    raise exception 'Synthetic access credential protection chain is missing';
  end if;
  if regexp_count(pg_get_functiondef('public.club_refresh_holder_access_projection()'::regprocedure),'perform[[:space:]]+public\.club_ensure_person_access_credentials\(r\.organisation_id,r\.id\);')<>1
     or regexp_count(pg_get_functiondef('public.club_refresh_grant_access_projection()'::regprocedure),'perform[[:space:]]+public\.club_ensure_person_access_credentials\(r\.organisation_id,r\.id\);')<>1 then
    raise exception 'Access projections no longer call the protected credential helper';
  end if;
  if position('c.acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or position('synthetic_acceptance_test' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''pin''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''qrToken''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''pinCredentialId''[[:space:]]*,[[:space:]]*null')<>1
     or regexp_count(pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure),'''qrCredentialId''[[:space:]]*,[[:space:]]*null')<>1
     or position('club_ensure_person_access_credentials_acceptance_base(p_organisation_id,p_customer_id)' in pg_get_functiondef('public.club_ensure_person_access_credentials(uuid,uuid)'::regprocedure))=0
     or has_function_privilege('anon','public.club_ensure_person_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.club_ensure_person_access_credentials(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.club_ensure_person_access_credentials_acceptance_base(uuid,uuid)','execute')
     or position('c.acceptance_test' in pg_get_functiondef('public.club_guard_madhouse_acceptance_access_credential()'::regprocedure))=0
     or position('Synthetic acceptance members cannot receive physical access credentials' in pg_get_functiondef('public.club_guard_madhouse_acceptance_access_credential()'::regprocedure))=0
     or has_function_privilege('anon','public.club_guard_madhouse_acceptance_access_credential()','execute')
     or has_function_privilege('authenticated','public.club_guard_madhouse_acceptance_access_credential()','execute') then
    raise exception 'Synthetic access helper behavior or restricted permissions are not installed';
  end if;
  if exists(select 1 from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and member_joinable) then
    raise exception 'General Madhouse joining is already open; controlled acceptance refuses this state';
  end if;
end;
$preflight$;

create table if not exists public.club_madhouse_day_pass_acceptance_window (
  organisation_id uuid primary key references public.club_organisations(id) on delete cascade,
  recipient_email text not null default 'testing3@r12.live',
  enabled boolean not null default false,
  expires_at timestamptz,
  changed_at timestamptz not null default now(),
  changed_by uuid references auth.users(id),
  check (organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'),
  check (recipient_email='testing3@r12.live'),
  check (not enabled or expires_at is not null)
);
alter table public.club_madhouse_day_pass_acceptance_window enable row level security;
revoke all on public.club_madhouse_day_pass_acceptance_window from public,anon,authenticated;
grant select,insert,update,delete on public.club_madhouse_day_pass_acceptance_window to service_role;
insert into public.club_madhouse_day_pass_acceptance_window(organisation_id,enabled,expires_at)
values('fa44592a-1593-4ad3-a621-63a4a4bcbceb',false,null) on conflict(organisation_id) do nothing;

create or replace function public.club_madhouse_day_pass_acceptance_recipient_enabled(p_organisation_id uuid,p_user_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select p_organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and p_user_id is not null
    and exists(
      select 1 from auth.users u
      join public.club_madhouse_day_pass_acceptance_window w on w.organisation_id=p_organisation_id
      where u.id=p_user_id and u.email_confirmed_at is not null
        and lower(btrim(u.email))='testing3@r12.live'
        and w.recipient_email='testing3@r12.live'
        and w.enabled and w.expires_at>now()
    );
$$;

create or replace function public.club_madhouse_day_pass_acceptance_allowed(p_organisation_id uuid,p_product_id uuid,p_user_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select public.club_madhouse_day_pass_acceptance_recipient_enabled(p_organisation_id,p_user_id)
    and exists(select 1 from public.club_products p join public.club_organisations o on o.id=p.organisation_id
      where p.id=p_product_id and p.organisation_id=p_organisation_id and o.active and not o.member_joinable
        and p.kind='membership' and p.sellable and p.archived_at is null
        and p.price_minor=500 and p.currency='GBP' and p.duration_days=1 and p.billing<>'recurring')
    and not exists(select 1 from public.club_membership_holders h
      join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
      where h.organisation_id=p_organisation_id and (h.user_id=p_user_id or exists(
        select 1 from public.club_customers c where c.id=h.customer_id and c.organisation_id=h.organisation_id and c.user_id=p_user_id))
        and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now()));
$$;
revoke all on function public.club_madhouse_day_pass_acceptance_recipient_enabled(uuid,uuid) from public,anon,authenticated;
revoke all on function public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid) to service_role;

-- The synthetic identity guard keeps its existing two invitation recipients;
-- the separate Day Pass window is accepted only for this exact identity.
do $patch_acceptance_guards$
declare v_definition text; v_old text; v_new text; v_count integer;
begin
  v_definition:=pg_get_functiondef('public.club_guard_madhouse_acceptance_customer()'::regprocedure);
  v_old:='select enabled and expires_at>now\(\) into controlled from public\.club_madhouse_acceptance_control[[:space:]]+where organisation_id=new\.organisation_id;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected customer acceptance-window check (% matches); no patch made',v_count; end if;
  v_new:='select coalesce((select enabled and expires_at>now() from public.club_madhouse_acceptance_control where organisation_id=new.organisation_id),false) or exists(select 1 from public.club_madhouse_day_pass_acceptance_window w where w.organisation_id=new.organisation_id and w.recipient_email=normalized_email and w.enabled and w.expires_at>now()) or exists(select 1 from public.club_membership_join_requests j where j.organisation_id=new.organisation_id and j.customer_id=new.id and j.checkout_kind=''day_pass'' and j.upfront_amount_minor=500 and j.upfront_payment_state=''confirmed'' and not coalesce(j.stripe_initial_charge_reversed,false)) into controlled;';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if regexp_count(v_definition,'club_madhouse_day_pass_acceptance_window')<>1 then raise exception 'Acceptance customer window was not installed exactly once'; end if;

  v_old:='not exists\([[:space:]]*select 1 from public\.club_madhouse_acceptance_recipients r[[:space:]]+where r\.organisation_id=new\.organisation_id[[:space:]]+and r\.active and r\.email=normalized_email\)';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>2 then raise exception 'Unexpected customer recipient allowlist (% matches; expected 2); no patch made',v_count; end if;
  v_new:='not exists(select 1 from public.club_madhouse_acceptance_recipients r where r.organisation_id=new.organisation_id and r.active and r.email=normalized_email) and not exists(select 1 from public.club_madhouse_day_pass_acceptance_window w where w.organisation_id=new.organisation_id and w.recipient_email=normalized_email and w.enabled and w.expires_at>now()) and not exists(select 1 from public.club_membership_join_requests j where j.organisation_id=new.organisation_id and j.customer_id=new.id and j.checkout_kind=''day_pass'' and j.upfront_amount_minor=500 and j.upfront_payment_state=''confirmed'' and not coalesce(j.stripe_initial_charge_reversed,false))';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if regexp_count(v_definition,'r.email=normalized_email\) and not exists\(select 1 from public\.club_madhouse_day_pass_acceptance_window')<>2 then raise exception 'Both customer recipient guards were not extended'; end if;
  execute v_definition;

  v_definition:=pg_get_functiondef('public.club_guard_madhouse_acceptance_membership()'::regprocedure);
  v_old:='select enabled and expires_at>now\(\) into controlled from public\.club_madhouse_acceptance_control[[:space:]]+where organisation_id=new\.organisation_id;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected membership acceptance-window check (% matches); no patch made',v_count; end if;
  v_new:='select coalesce((select enabled and expires_at>now() from public.club_madhouse_acceptance_control where organisation_id=new.organisation_id),false) or exists(select 1 from public.club_madhouse_day_pass_acceptance_window w where w.organisation_id=new.organisation_id and w.recipient_email=''testing3@r12.live'' and w.enabled and w.expires_at>now()) or exists(select 1 from public.club_membership_join_requests j where ''join:''||j.id::text=new.assignment_idempotency_key and j.organisation_id=new.organisation_id and j.checkout_kind=''day_pass'' and j.upfront_payment_state=''confirmed'' and not coalesce(j.stripe_initial_charge_reversed,false)) into controlled;';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if regexp_count(v_definition,'club_madhouse_day_pass_acceptance_window')<>1 then raise exception 'Acceptance membership window was not installed exactly once'; end if;

  -- The holder check must admit exactly the recipient in either test lane.
  v_old:='join public\.club_madhouse_acceptance_recipients r[[:space:]]+on r\.organisation_id=c\.organisation_id and r\.email=lower\(btrim\(c\.email\)\) and r\.active';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected membership holder allowlist join (% matches); no patch made',v_count; end if;
  v_new:='left join public.club_madhouse_acceptance_recipients r on r.organisation_id=c.organisation_id and r.email=lower(btrim(c.email)) and r.active';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if regexp_count(v_definition,'left join public\.club_madhouse_acceptance_recipients r')<>1 then raise exception 'Membership holder allowlist join was not patched exactly once'; end if;

  v_old:='and h\.membership_id=new\.id and c\.acceptance_test\)';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected synthetic holder predicate (% matches); no patch made',v_count; end if;
  v_new:='and h.membership_id=new.id and c.acceptance_test and (r.email is not null or exists(select 1 from public.club_madhouse_day_pass_acceptance_window w where w.organisation_id=c.organisation_id and w.recipient_email=lower(btrim(c.email)) and w.enabled and w.expires_at>now()) or exists(select 1 from public.club_membership_join_requests j where j.organisation_id=c.organisation_id and j.customer_id=c.id and j.user_id=c.user_id and ''join:''||j.id::text=new.assignment_idempotency_key and j.checkout_kind=''day_pass'' and j.upfront_payment_state=''confirmed'' and not coalesce(j.stripe_initial_charge_reversed,false))))';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if position('w.recipient_email=lower(btrim(c.email))' in v_definition)=0 then raise exception 'Acceptance membership recipient predicate was not patched'; end if;
  execute v_definition;
end;
$patch_acceptance_guards$;

-- Authenticated directory RPCs expose Madhouse only to the exact verified
-- recipient during the separate closed-by-default acceptance window.
do $patch_directory$
declare v_definition text; v_old text; v_new text; v_count integer;
begin
  v_definition:=pg_get_functiondef('public.club_list_joinable_organisations()'::regprocedure);
  v_old:='where[[:space:]]+active[[:space:]]+and[[:space:]]+member_joinable';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected joinable-organisation gate (% matches); no patch made',v_count; end if;
  v_new:='where active and (member_joinable or (id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and public.club_madhouse_day_pass_acceptance_recipient_enabled(id,auth.uid())))';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if position('club_madhouse_day_pass_acceptance_recipient_enabled(id,auth.uid())' in v_definition)=0 then raise exception 'Joinable-organisation acceptance gate was not installed'; end if;
  execute v_definition;

  v_definition:=pg_get_functiondef('public.club_list_joinable_memberships(uuid)'::regprocedure);
  v_old:='o\.active[[:space:]]+and[[:space:]]+o\.member_joinable';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected joinable-product gate (% matches); no patch made',v_count; end if;
  v_new:='o.active and (o.member_joinable or (o.id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and public.club_madhouse_day_pass_acceptance_allowed(o.id,p.id,auth.uid())))';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if position('club_madhouse_day_pass_acceptance_allowed(o.id,p.id,auth.uid())' in v_definition)=0 then raise exception 'Joinable-product acceptance gate was not installed'; end if;
  execute v_definition;
end;
$patch_directory$;

-- The standard RPC remains authoritative for account ownership, catalogue
-- pricing, idempotency and agreement acceptance. Only the one verified test
-- account can pass its tenant/product gate while member_joinable is false.
do $patch_start$
declare v_definition text; v_old text; v_new text; v_count integer;
begin
  v_definition:=pg_get_functiondef('public.club_start_membership_joining(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text)'::regprocedure);
  v_old:='v_fee_configured[[:space:]]+boolean[[:space:]]*:=false;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected joining RPC declaration (% matches); no patch made',v_count; end if;
  v_old:='if[[:space:]]+v_auth\.email[[:space:]]+is[[:space:]]+distinct[[:space:]]+from[[:space:]]+lower\(btrim\(p_email\)\)[[:space:]]+then[[:space:]]+raise[[:space:]]+exception[[:space:]]+''Joining email must match the signed-in account''[[:space:]]+using[[:space:]]+errcode=''42501''[[:space:]]*;[[:space:]]+end[[:space:]]+if;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected joining identity check (% matches); no patch made',v_count; end if;

  v_old:='o\.active[[:space:]]+and[[:space:]]+o\.member_joinable;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected joining tenant gate (% matches); no patch made',v_count; end if;
  v_new:='o.active and (o.member_joinable or public.club_madhouse_day_pass_acceptance_allowed(p_organisation_id,p_product_id,v_user));';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');

  -- The creation form is whitespace-tolerant and unique. Authenticated signup
  -- cannot set acceptance_test; the service-role fulfilment marks only after
  -- verified payment and before any membership-holder side effects.
  v_old:='insert[[:space:]]+into[[:space:]]+public\.club_customers[[:space:]]*\([[:space:]]*organisation_id[[:space:]]*,[[:space:]]*user_id[[:space:]]*,[[:space:]]*display_name[[:space:]]*,[[:space:]]*email[[:space:]]*,[[:space:]]*phone[[:space:]]*,[[:space:]]*status[[:space:]]*\)[[:space:]]*values[[:space:]]*\([^;]*?\)[[:space:]]*returning[[:space:]]+\*[[:space:]]+into[[:space:]]+v_customer[[:space:]]*;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected customer creation statement (% matches); no patch made',v_count; end if;
  v_new:='insert into public.club_customers(organisation_id,user_id,display_name,email,phone,status,acceptance_test) values(p_organisation_id,v_user,btrim(p_first_name)||'' ''||btrim(p_last_name),v_auth.email,btrim(p_phone),''customer'',false) returning * into v_customer;';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');

  v_old:='update[[:space:]]+public\.club_customers[[:space:]]+set[[:space:]]+display_name[[:space:]]*=';
  if regexp_count(v_definition,v_old)<>1 then raise exception 'Unexpected joining customer update statement; no patch made'; end if;
  execute v_definition;

  v_definition:=pg_get_functiondef('public.club_start_madhouse_public_joining_optional_home_location(uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,boolean,boolean,boolean,text,text,text,text,text,text)'::regprocedure);
  v_old:='and[[:space:]]+member_joinable';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected agreement wrapper tenant gate (% matches); no patch made',v_count; end if;
  v_new:='and (member_joinable or public.club_madhouse_day_pass_acceptance_allowed(p_organisation_id,p_product_id,auth.uid()))';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if position('club_madhouse_day_pass_acceptance_allowed(p_organisation_id,p_product_id,auth.uid())' in v_definition)=0 then raise exception 'Agreement wrapper acceptance gate was not installed'; end if;
  execute v_definition;
end;
$patch_start$;

-- Classify the just-created paid Day Pass membership after its holder row
-- exists, but before product entitlements are allocated by verified Stripe
-- fulfilment. Never create a provider billing arrangement for this pass.
-- The Stripe function reaches this patch only after its top-level checks have
-- required a confirmed, unreversed payment and (for monthly products) a
-- confirmed active subscription. Mark the exact one-day Day Pass customer
-- synthetic before inserting the holder, because holder/access projection
-- triggers can run synchronously. Mark the membership after the holder exists
-- but before entitlement grants are allocated. No billing arrangement is made.
do $patch_activation$
declare v_definition text; v_old text; v_new text; v_count integer;
begin
  v_definition:=pg_get_functiondef('public.club_activate_verified_stripe_join(uuid)'::regprocedure);
  v_old:='insert[[:space:]]+into[[:space:]]+public\.club_membership_holders[[:space:]]*\([[:space:]]*id[[:space:]]*,[[:space:]]*membership_id[[:space:]]*,[[:space:]]*organisation_id[[:space:]]*,[[:space:]]*user_id[[:space:]]*\)[[:space:]]*values[[:space:]]*\([[:space:]]*gen_random_uuid\(\)[[:space:]]*,[[:space:]]*m\.id[[:space:]]*,[[:space:]]*r\.organisation_id[[:space:]]*,[[:space:]]*r\.user_id[[:space:]]*\)[[:space:]]*on[[:space:]]+conflict[[:space:]]+do[[:space:]]+nothing[[:space:]]*;';
  v_count:=regexp_count(v_definition,v_old);
  if v_count<>1 then raise exception 'Unexpected Stripe join holder insert (% matches); no patch made',v_count; end if;
  v_new:='update public.club_customers set acceptance_test=true where id=r.customer_id and organisation_id=r.organisation_id and lower(btrim(email))=''testing3@r12.live'' and r.checkout_kind=''day_pass'' and r.upfront_payment_state=''confirmed'' and not coalesce(r.stripe_initial_charge_reversed,false) and r.upfront_amount_minor=500 and p.currency=''GBP'' and r.stripe_subscription_id is null and m.ends_at=m.starts_at+interval ''1 day'' and exists(select 1 from public.club_madhouse_day_pass_acceptance_window w where w.organisation_id=r.organisation_id and w.recipient_email=''testing3@r12.live''); insert into public.club_membership_holders(id,membership_id,organisation_id,user_id) values(gen_random_uuid(),m.id,r.organisation_id,r.user_id) on conflict do nothing; update public.club_memberships set acceptance_test=true where id=m.id and organisation_id=r.organisation_id and exists(select 1 from public.club_customers c where c.id=r.customer_id and c.organisation_id=r.organisation_id and c.acceptance_test);';
  v_definition:=regexp_replace(v_definition,v_old,v_new,'g');
  if regexp_count(v_definition,'set acceptance_test=true where id=r.customer_id')<>1
     or regexp_count(v_definition,'set acceptance_test=true where id=m.id')<>1
     or position('acceptance_test=true where id=r.customer_id' in v_definition)>position('insert into public.club_membership_holders' in v_definition)
     or position('acceptance_test=true where id=m.id' in v_definition)<position('insert into public.club_membership_holders' in v_definition)
     or position('acceptance_test=true where id=m.id' in v_definition)>position('insert into public.club_entitlement_grants' in v_definition) then
    raise exception 'Synthetic classification is not ordered before access projection and entitlement allocation';
  end if;
  execute v_definition;
end;
$patch_activation$;

-- Preserve the access-guard branch's privilege boundary: ordinary authenticated
-- members cannot self-classify customers or alter synthetic membership status.
create or replace function public.club_guard_madhouse_acceptance_classification()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
     and new.acceptance_test
     and auth.role()='authenticated'
     and not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign') then
    raise exception 'Synthetic customer classification is restricted to authorised membership staff' using errcode='42501';
  end if;
  if new.acceptance_test and auth.role()='anon' then
    raise exception 'Anonymous users cannot classify acceptance identities' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_classification() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_classification on public.club_customers;
create trigger club_guard_madhouse_acceptance_classification before insert or update of acceptance_test
on public.club_customers for each row execute function public.club_guard_madhouse_acceptance_classification();

create or replace function public.club_guard_madhouse_acceptance_membership_privilege()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and auth.role()='authenticated' then
    if tg_op='INSERT' and new.acceptance_test
       and not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign') then
      raise exception 'Synthetic membership creation is restricted to authorised membership staff' using errcode='42501';
    elsif tg_op='UPDATE' and (old.acceptance_test or new.acceptance_test)
       and (new.acceptance_test is distinct from old.acceptance_test or new.status is distinct from old.status)
       and not public.club_capability_allowed(new.organisation_id,auth.uid(),'memberships.assign') then
      raise exception 'Synthetic membership status is restricted to authorised membership staff' using errcode='42501';
    end if;
  end if;
  if new.acceptance_test and auth.role()='anon' then
    raise exception 'Anonymous users cannot create synthetic memberships' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_membership_privilege() from public,anon,authenticated;
drop trigger if exists club_guard_madhouse_acceptance_membership_privilege on public.club_memberships;
create trigger club_guard_madhouse_acceptance_membership_privilege before insert or update of acceptance_test,status
on public.club_memberships for each row execute function public.club_guard_madhouse_acceptance_membership_privilege();

-- Synthetic Day Pass purchase may receive only the catalogue-defined, verified
-- one-day entitlement set. All other synthetic entitlement writes remain
-- rejected. The access projection stays inactive and credential creation stays
-- blocked, so this acceptance cannot unlock a physical door.
create or replace function public.club_guard_madhouse_acceptance_entitlement()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare allowed_test_pass boolean:=false;
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb' and (
    (new.membership_id is not null and exists(select 1 from public.club_memberships m where m.id=new.membership_id and m.organisation_id=new.organisation_id and m.acceptance_test))
    or exists(select 1 from public.club_customers c where c.organisation_id=new.organisation_id and c.user_id=new.user_id and c.acceptance_test)
  ) then
    select exists(
      select 1 from public.club_memberships m
      join public.club_membership_holders h on h.membership_id=m.id and h.organisation_id=m.organisation_id and h.user_id=new.user_id
      join public.club_customers c on c.organisation_id=m.organisation_id and c.user_id=new.user_id and c.acceptance_test
      join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
      join public.club_membership_join_requests r on r.organisation_id=m.organisation_id and r.customer_id=c.id and r.user_id=c.user_id and 'join:'||r.id::text=m.assignment_idempotency_key
      join public.club_product_entitlements e on e.organisation_id=p.organisation_id and e.product_id=p.id and e.entitlement_key=new.entitlement_key
      where m.id=new.membership_id and m.organisation_id=new.organisation_id and m.acceptance_test
        and r.checkout_kind='day_pass' and r.upfront_payment_state='confirmed' and not coalesce(r.stripe_initial_charge_reversed,false)
        and r.stripe_subscription_id is null and p.kind='membership' and p.price_minor=500 and p.currency='GBP'
        and p.duration_days=1 and p.billing<>'recurring' and m.ends_at=m.starts_at+interval '1 day'
        and new.starts_at=m.starts_at and new.ends_at=m.ends_at and new.source=m.source
        and new.scope=e.scope and coalesce(new.location_ids,'{}')=coalesce(e.location_ids,'{}')
    ) into allowed_test_pass;
    if not allowed_test_pass then raise exception 'Synthetic acceptance members cannot receive non-acceptance entitlements' using errcode='42501'; end if;
  end if;
  return new;
end; $$;
revoke all on function public.club_guard_madhouse_acceptance_entitlement() from public,anon,authenticated;

-- Test identities may never create or mutate activation invitations. Their
-- account journey is the one-person joining flow, separate from the two
-- existing-member invitation recipients.
create or replace function public.club_reject_day_pass_test_invitation()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
     and lower(btrim(new.invited_email))='testing3@r12.live' then
    raise exception 'The Day Pass acceptance identity cannot receive an existing-member invitation' using errcode='42501';
  end if;
  return new;
end; $$;
revoke all on function public.club_reject_day_pass_test_invitation() from public,anon,authenticated;
drop trigger if exists club_reject_day_pass_test_invitation on public.club_madhouse_member_activation_invitations;
create trigger club_reject_day_pass_test_invitation before insert or update of invited_email,organisation_id
on public.club_madhouse_member_activation_invitations for each row execute function public.club_reject_day_pass_test_invitation();

-- Fix the confirmed 88cc610 omission: updates to credential type, permanence,
-- or active status must run the synthetic access guard too.
drop trigger if exists club_guard_madhouse_acceptance_access_credential on public.club_access_credentials;
create trigger club_guard_madhouse_acceptance_access_credential
before insert or update of organisation_id,customer_id,credential_type,permanent,status
on public.club_access_credentials for each row execute function public.club_guard_madhouse_acceptance_access_credential();

do $postflight$
begin
  if not exists(select 1 from pg_trigger where tgrelid='public.club_access_credentials'::regclass
      and tgname='club_guard_madhouse_acceptance_access_credential' and not tgisinternal
      and pg_get_triggerdef(oid) ilike '%credential_type%' and pg_get_triggerdef(oid) ilike '%permanent%' and pg_get_triggerdef(oid) ilike '%status%') then
    raise exception 'Credential guard does not cover all credential mutations';
  end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.club_customers'::regclass and tgname='club_guard_madhouse_acceptance_classification' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgrelid='public.club_memberships'::regclass and tgname='club_guard_madhouse_acceptance_membership_privilege' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_arrangements'::regclass and tgname='club_guard_madhouse_acceptance_arrangement' and not tgisinternal)
     or not exists(select 1 from pg_trigger where tgrelid='public.club_membership_billing_obligations'::regclass and tgname='club_guard_madhouse_acceptance_obligation' and not tgisinternal) then
    raise exception 'Synthetic classification, status, or recurring billing guards are incomplete';
  end if;
  if (select member_joinable from public.club_organisations where id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'General Madhouse joining must remain disabled';
  end if;
  if not (select not enabled and expires_at is null and not campaign_enabled from public.club_madhouse_acceptance_control where organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb') then
    raise exception 'Existing-member acceptance window must remain closed';
  end if;
  if has_function_privilege('anon','public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid)','execute')
     or has_function_privilege('authenticated','public.club_madhouse_day_pass_acceptance_allowed(uuid,uuid,uuid)','execute') then
    raise exception 'Acceptance helper must not be callable by clients';
  end if;
end;
$postflight$;

commit;
