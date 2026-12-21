-- Restore automatic verified-email linking on every native and web Member Area
-- read. 2026-12-31-recognise-linked-members-without-membership.sql replaced
-- club_list_my_memberships with a plain SQL reader and removed this call.
begin;

do $preflight$
begin
  if to_regprocedure('public.club_auto_link_verified_imported_member()') is null
     or to_regprocedure('public.club_claim_existing_member(uuid,uuid)') is null
     or to_regprocedure('public.club_imported_member_email_is_ambiguous(uuid,uuid,text)') is null
     or to_regprocedure('public.club_list_my_memberships()') is null then
    raise exception 'Verified Madhouse member-linking prerequisites are missing';
  end if;
  if position('email_confirmed_at' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('club_claim_existing_member' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('club_imported_member_email_is_ambiguous' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0
     or position('if not c.acceptance_test then' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0 then
    raise exception 'Canonical claim safeguards are not installed';
  end if;
end;
$preflight$;

-- Restore the existing canonical auto-link step before the native/browser
-- membership list. This only links one exact, unique, verified and
-- non-ambiguous customer using the existing audited claimant. It does not
-- create customers, alter customer contact details, or extend membership.
create or replace function public.club_list_my_memberships()
returns setof jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_link_result jsonb;
begin
  if auth.uid() is null then return; end if;
  v_link_result:=public.club_auto_link_verified_imported_member();
  return query
  select jsonb_build_object(
    'organisation',jsonb_build_object('id',o.id,'name',o.name,'slug',o.slug,'active',o.active,'branding',o.branding),
    'membership',jsonb_build_object('id',m.id,'product_name',p.name,'status',m.status,'starts_at',m.starts_at,'ends_at',m.ends_at)
  )
  from public.club_membership_holders h
  join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
  join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
  join public.club_organisations o on o.id=m.organisation_id
  where h.user_id=auth.uid() and o.active
  union all
  select jsonb_build_object(
    'organisation',jsonb_build_object('id',o.id,'name',o.name,'slug',o.slug,'active',o.active,'branding',o.branding),
    'membership',null
  )
  from public.club_customers c
  join public.club_organisations o on o.id=c.organisation_id and o.active
  where c.user_id=auth.uid() and not exists (
    select 1 from public.club_membership_holders h
    where h.organisation_id=c.organisation_id and h.user_id=auth.uid()
  );
end; $$;
revoke all on function public.club_list_my_memberships() from public,anon;
grant execute on function public.club_list_my_memberships() to authenticated;

do $postflight$
begin
  if has_function_privilege('anon','public.club_list_my_memberships()','execute')
     or not has_function_privilege('authenticated','public.club_list_my_memberships()','execute')
     or position('club_auto_link_verified_imported_member()' in pg_get_functiondef('public.club_list_my_memberships()'::regprocedure))=0
     or position('club_claim_existing_member' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('email_confirmed_at' in pg_get_functiondef('public.club_auto_link_verified_imported_member()'::regprocedure))=0
     or position('club_imported_member_email_is_ambiguous' in pg_get_functiondef('public.club_claim_existing_member(uuid,uuid)'::regprocedure))=0 then
    raise exception 'Verified Madhouse member-link recovery postflight failed';
  end if;
end;
$postflight$;
commit;
