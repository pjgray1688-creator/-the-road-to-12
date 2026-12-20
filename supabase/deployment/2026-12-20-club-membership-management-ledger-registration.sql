-- Run only after the four forward migrations in the release manifest have
-- each completed successfully. This transaction verifies installed effects,
-- then registers their exact full-path names and SHA-256 values.
begin;

do $preflight$
declare
  item record;
  definition text;
begin
  if to_regclass('public.r12_schema_migrations') is null then
    raise exception 'R12 migration ledger is missing; nothing was registered';
  end if;

  for item in select * from (values
    ('supabase/migrations/2026-12-20-club-operational-alert-filtering.sql','03e551fd129fcacb6e83140e77015e23873c410f7fe384c7e27e7af697626905'),
    ('supabase/migrations/2026-12-20-club-membership-provider-payment-history.sql','a7bbfb1b9b870fdc4cb03adf6d0e90fb2ab9e183ab9bf81c0adaeb9bbe434d3d'),
    ('supabase/migrations/2026-12-20-club-membership-household-conversion.sql','42d2e1f93736bfe96c26067a07e0047ed043f0ec2c5881b6fc13d0be1b155859'),
    ('supabase/migrations/2026-12-20-club-member-self-identity-resolution-hotfix.sql','09945fe77a2cff4e19c7f0dcef03e7d61fb439617878ff11c28572d2e0beb547')
  ) expected(migration_name,checksum)) loop
    if exists(select 1 from public.r12_schema_migrations m
      where m.migration_name in (item.migration_name,regexp_replace(item.migration_name,'^supabase/migrations/',''))
        and m.checksum is distinct from item.checksum) then
      raise exception 'Migration ledger checksum conflict for %; nothing was registered',item.migration_name;
    end if;
  end loop;

  if to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)') is null
     or to_regprocedure('public.club_list_customer_gocardless_transactions(uuid,uuid)') is null
     or to_regprocedure('public.club_list_customer_stripe_transactions(uuid,uuid)') is null
     or to_regprocedure('public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)') is null
     or to_regprocedure('public.club_resolve_member_identity(uuid,uuid)') is null then
    raise exception 'One or more of the four migration effects are not installed; nothing was registered';
  end if;

  definition:=pg_get_functiondef('public.club_get_madhouse_operations_dashboard(uuid)'::regprocedure);
  if position('recent_arrears' in definition)=0
     or position('imported.imported_customer_id=c.id' in definition)=0
     or position('interval ''30 days''' in definition)=0 then
    raise exception 'Operational alert postflight failed; nothing was registered';
  end if;

  definition:=pg_get_functiondef('public.club_list_customer_gocardless_transactions(uuid,uuid)'::regprocedure);
  if position('membership_id' in definition)=0 then
    raise exception 'GoCardless membership history postflight failed; nothing was registered';
  end if;
  definition:=pg_get_functiondef('public.club_list_customer_stripe_transactions(uuid,uuid)'::regprocedure);
  if position('membership_id' in definition)=0 then
    raise exception 'Stripe membership history postflight failed; nothing was registered';
  end if;

  definition:=pg_get_functiondef('public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)'::regprocedure);
  if position('memberships.manage' in definition)=0
     or position('memberships.assign' in definition)=0
     or position('p_payer_customer_id' in definition)=0
     or position('p_additional_customer_id' in definition)=0
     or position('billing_arrangement_changed'',false' in definition)=0
     or position('acceptance_test' in definition)=0 then
    raise exception 'Household conversion safety postflight failed; nothing was registered';
  end if;

  definition:=pg_get_functiondef('public.club_resolve_member_identity(uuid,uuid)'::regprocedure);
  if position('auth.uid() is distinct from p_user_id' in definition)=0
     or position('club_has_active_role' in definition)=0
     or position('m.active' in definition)=0 then
    raise exception 'Member self-identity authorization postflight failed; nothing was registered';
  end if;

  if has_function_privilege('anon','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or has_function_privilege('anon','public.club_list_customer_gocardless_transactions(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_list_customer_stripe_transactions(uuid,uuid)','execute')
     or has_function_privilege('anon','public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)','execute')
     or has_function_privilege('anon','public.club_resolve_member_identity(uuid,uuid)','execute') then
    raise exception 'Anonymous execution is unexpectedly granted; nothing was registered';
  end if;

  if not has_function_privilege('authenticated','public.club_get_madhouse_operations_dashboard(uuid)','execute')
     or not has_function_privilege('authenticated','public.club_list_customer_gocardless_transactions(uuid,uuid)','execute')
     or not has_function_privilege('authenticated','public.club_list_customer_stripe_transactions(uuid,uuid)','execute')
     or not has_function_privilege('authenticated','public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_resolve_member_identity(uuid,uuid)','execute') then
    raise exception 'Authenticated workflow grants are missing; nothing was registered';
  end if;

  if exists(select 1 from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      where p.oid in (
        to_regprocedure('public.club_get_madhouse_operations_dashboard(uuid)'),
        to_regprocedure('public.club_list_customer_gocardless_transactions(uuid,uuid)'),
        to_regprocedure('public.club_list_customer_stripe_transactions(uuid,uuid)'),
        to_regprocedure('public.club_convert_membership_to_shared(uuid,uuid,uuid,uuid,uuid,text,text)'),
        to_regprocedure('public.club_resolve_member_identity(uuid,uuid)'))
        and a.grantee=0 and a.privilege_type='EXECUTE') then
    raise exception 'PUBLIC execution is unexpectedly granted; nothing was registered';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values
  ('supabase/migrations/2026-12-20-club-operational-alert-filtering.sql','03e551fd129fcacb6e83140e77015e23873c410f7fe384c7e27e7af697626905','manual-forward-release','Tenant- and capability-scoped actionable operational alert categories.'),
  ('supabase/migrations/2026-12-20-club-membership-provider-payment-history.sql','a7bbfb1b9b870fdc4cb03adf6d0e90fb2ab9e183ab9bf81c0adaeb9bbe434d3d','manual-forward-release','Expose existing provider payment membership associations in authorised member history.'),
  ('supabase/migrations/2026-12-20-club-membership-household-conversion.sql','42d2e1f93736bfe96c26067a07e0047ed043f0ec2c5881b6fc13d0be1b155859','manual-forward-release','Audited Couples/Family conversion preserves existing payer, amount and coverage.'),
  ('supabase/migrations/2026-12-20-club-member-self-identity-resolution-hotfix.sql','09945fe77a2cff4e19c7f0dcef03e7d61fb439617878ff11c28572d2e0beb547','manual-forward-release','Permit authenticated active members to resolve only their own identity.')
on conflict(migration_name) do nothing;

do $postflight$
begin
  if (select count(*) from public.r12_schema_migrations where (migration_name,checksum) in (
    ('supabase/migrations/2026-12-20-club-operational-alert-filtering.sql','03e551fd129fcacb6e83140e77015e23873c410f7fe384c7e27e7af697626905'),
    ('supabase/migrations/2026-12-20-club-membership-provider-payment-history.sql','a7bbfb1b9b870fdc4cb03adf6d0e90fb2ab9e183ab9bf81c0adaeb9bbe434d3d'),
    ('supabase/migrations/2026-12-20-club-membership-household-conversion.sql','42d2e1f93736bfe96c26067a07e0047ed043f0ec2c5881b6fc13d0be1b155859'),
    ('supabase/migrations/2026-12-20-club-member-self-identity-resolution-hotfix.sql','09945fe77a2cff4e19c7f0dcef03e7d61fb439617878ff11c28572d2e0beb547')
  ))<>4 then
    raise exception 'Four-migration ledger postflight failed; transaction rolled back';
  end if;
end;
$postflight$;

commit;
