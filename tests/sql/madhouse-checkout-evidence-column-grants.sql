-- Production-equivalent proof for checkout-evidence service permissions.
-- The service role may read the listed evidence columns, but no full table or
-- unrelated columns. No production data is involved.
do $$
declare
  column_name text;
begin
  foreach column_name in array array[
    'id','organisation_id','user_id','product_id',
    'membership_terms_version','membership_terms_url',
    'privacy_notice_url','membership_terms_sha256','terms_accepted_at'
  ] loop
    if not has_column_privilege('service_role','public.club_membership_join_requests',column_name,'SELECT') then
      raise exception 'service_role cannot read required join evidence column %',column_name;
    end if;
  end loop;
  if has_table_privilege('service_role','public.club_membership_join_requests','SELECT')
     or has_column_privilege('service_role','public.club_membership_join_requests','status','SELECT') then
    raise exception 'service_role has broader join-request visibility than the production hotfix';
  end if;

  if not has_column_privilege('service_role','public.club_organisations','id','SELECT')
     or not has_column_privilege('service_role','public.club_organisations','slug','SELECT')
     or has_table_privilege('service_role','public.club_organisations','SELECT')
     or has_column_privilege('service_role','public.club_organisations','name','SELECT') then
    raise exception 'service_role organisation lookup is not column-scoped';
  end if;

  foreach column_name in array array[
    'organisation_id','join_request_id','user_id','agreement_version',
    'agreement_url','privacy_notice_url','agreement_content',
    'agreement_sha256','accepted_at'
  ] loop
    if not has_column_privilege('service_role','public.club_madhouse_join_agreement_snapshots',column_name,'SELECT') then
      raise exception 'service_role cannot read required agreement evidence column %',column_name;
    end if;
  end loop;
  if has_table_privilege('service_role','public.club_madhouse_join_agreement_snapshots','SELECT')
     or has_column_privilege('service_role','public.club_madhouse_join_agreement_snapshots','created_at','SELECT') then
    raise exception 'service_role has broader agreement snapshot visibility than the production hotfix';
  end if;

  if has_table_privilege('anon','public.club_membership_join_requests','SELECT')
     or has_table_privilege('anon','public.club_madhouse_join_agreement_snapshots','SELECT') then
    raise exception 'Anonymous role received checkout evidence access';
  end if;
end;
$$;
