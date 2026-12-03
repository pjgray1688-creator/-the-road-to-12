-- Read-only postflight for the three narrow Finance service-role SELECT grants.
begin read only;
do $verify$
begin
  if not has_table_privilege('service_role','public.club_legacy_membership_review','select')
    or not has_table_privilege('service_role','public.club_provider_customer_identity_links','select')
    or not has_table_privilege('service_role','public.club_provider_financial_transactions','select') then
    raise exception 'One or more Finance service-role SELECT grants are missing';
  end if;
  if has_table_privilege('authenticated','public.club_provider_customer_identity_links','select')
    or has_table_privilege('anon','public.club_provider_customer_identity_links','select')
    or has_table_privilege('authenticated','public.club_legacy_membership_review','select')
    or has_table_privilege('anon','public.club_legacy_membership_review','select')
    or has_table_privilege('authenticated','public.club_provider_financial_transactions','select')
    or has_table_privilege('anon','public.club_provider_financial_transactions','select') then
    raise exception 'Unexpected client SELECT privilege found';
  end if;
end;
$verify$;
select table_name, has_table_privilege('service_role','public.'||table_name,'select') as service_role_select
from (values ('club_legacy_membership_review'),('club_provider_customer_identity_links'),('club_provider_financial_transactions')) required(table_name);
