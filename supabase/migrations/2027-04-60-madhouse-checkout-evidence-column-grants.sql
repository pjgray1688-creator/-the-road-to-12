-- Preserve the production checkout-evidence access hotfix as a reviewed,
-- forward-only migration. These are column-level grants only; no table-level
-- SELECT permission is added. Keep them until the replacement scoped evidence
-- RPC is deployed.
begin;

grant select (
  id, organisation_id, user_id, product_id,
  membership_terms_version, membership_terms_url,
  privacy_notice_url, membership_terms_sha256,
  terms_accepted_at
) on table public.club_membership_join_requests to service_role;

grant select (id, slug)
  on table public.club_organisations to service_role;

grant select (
  organisation_id, join_request_id, user_id,
  agreement_version, agreement_url, privacy_notice_url,
  agreement_content, agreement_sha256, accepted_at
) on table public.club_madhouse_join_agreement_snapshots to service_role;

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
      raise exception 'Missing service checkout-evidence grant on join request column %',column_name;
    end if;
  end loop;
  if has_table_privilege('service_role','public.club_membership_join_requests','SELECT')
     or has_column_privilege('service_role','public.club_membership_join_requests','status','SELECT') then
    raise exception 'Join-request evidence grants must remain column-scoped';
  end if;

  if not has_column_privilege('service_role','public.club_organisations','id','SELECT')
     or not has_column_privilege('service_role','public.club_organisations','slug','SELECT')
     or has_table_privilege('service_role','public.club_organisations','SELECT')
     or has_column_privilege('service_role','public.club_organisations','name','SELECT') then
    raise exception 'Organisation lookup grant is not limited to id and slug';
  end if;

  foreach column_name in array array[
    'organisation_id','join_request_id','user_id','agreement_version',
    'agreement_url','privacy_notice_url','agreement_content',
    'agreement_sha256','accepted_at'
  ] loop
    if not has_column_privilege('service_role','public.club_madhouse_join_agreement_snapshots',column_name,'SELECT') then
      raise exception 'Missing service checkout-evidence grant on agreement snapshot column %',column_name;
    end if;
  end loop;
  if has_table_privilege('service_role','public.club_madhouse_join_agreement_snapshots','SELECT')
     or has_column_privilege('service_role','public.club_madhouse_join_agreement_snapshots','created_at','SELECT') then
    raise exception 'Agreement snapshot grants must remain column-scoped';
  end if;
end;
$$;

commit;
