-- Read-only release checks for GoCardless Finance period semantics.
begin read only;
do $verify$
declare definition text; metadata record;
begin
  select pg_get_functiondef(to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)')) into definition;
  select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) owner_name into metadata from pg_proc p
    where p.oid=to_regprocedure('public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)');
  if definition is null or position('Europe/London' in definition)=0 or position('provider_status_updated_at' in definition)=0
    or position('provider_paid_out_undated_count' in definition)=0
    or not metadata.prosecdef or metadata.owner_name<>'postgres' or not ('search_path=pg_catalog, public'=any(metadata.proconfig))
    or not has_function_privilege('authenticated','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE')
    or has_function_privilege('anon','public.club_list_gocardless_finance_transactions(uuid,timestamptz,timestamptz,integer)','EXECUTE') then
    raise exception 'GoCardless finance date or security postflight failed';
  end if;
end;
$verify$;
select 'collection date for scheduled rows; status update date for provider-paid rows; no bank settlement assertion' as reporting_semantics;
