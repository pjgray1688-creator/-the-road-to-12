-- Preserve the optional home-gym behaviour for public Madhouse registration
-- while binding the exact agreement acceptance to the join request.
create or replace function public.club_start_madhouse_public_joining_optional_home_location(
  p_organisation_id uuid,p_product_id uuid,p_home_location_id uuid,p_first_name text,p_last_name text,
  p_email text,p_phone text,p_date_of_birth date,p_address_line_1 text,p_address_line_2 text,
  p_town_city text,p_postcode text,p_emergency_name text,p_emergency_phone text,
  p_terms_accepted boolean,p_privacy_accepted boolean,p_marketing_consent boolean,
  p_payment_method text,p_idempotency_key text,p_terms_version text,p_terms_url text,
  p_privacy_notice_url text,p_terms_sha256 text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; v_request_id uuid; v_request public.club_membership_join_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not coalesce(p_terms_accepted,false) or length(btrim(coalesce(p_terms_version,''))) not between 1 and 100
    or length(btrim(coalesce(p_terms_url,'')))>2048 or coalesce(p_terms_url,'') !~ '^https://[^[:space:]]+$'
    or coalesce(p_terms_sha256,'') !~ '^[0-9a-f]{64}$' then
    raise exception 'The current Madhouse membership agreement must be reviewed and accepted' using errcode='22023';
  end if;
  if not coalesce(p_privacy_accepted,false) or length(btrim(coalesce(p_privacy_notice_url,'')))>2048
    or coalesce(p_privacy_notice_url,'') !~ '^https://[^[:space:]]+$' then
    raise exception 'The current Madhouse privacy notice must be reviewed and acknowledged' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym' and active and member_joinable) then
    raise exception 'Madhouse joining is unavailable' using errcode='42501';
  end if;
  if p_home_location_id is not null and not exists(
    select 1 from public.club_locations where id=p_home_location_id and organisation_id=p_organisation_id and active
  ) then raise exception 'Choose an active Madhouse home gym' using errcode='22023'; end if;

  result:=public.club_start_membership_joining_optional_home_location(
    p_organisation_id,p_product_id,p_home_location_id,p_first_name,p_last_name,p_email,p_phone,p_date_of_birth,
    p_address_line_1,p_address_line_2,p_town_city,p_postcode,p_emergency_name,p_emergency_phone,
    p_terms_accepted,p_privacy_accepted,p_marketing_consent,p_payment_method,p_idempotency_key
  );
  v_request_id:=(result->'request'->>'id')::uuid;
  update public.club_membership_join_requests set
    terms_accepted_at=case when membership_terms_version is distinct from btrim(p_terms_version)
      or membership_terms_url is distinct from btrim(p_terms_url)
      or membership_terms_sha256 is distinct from p_terms_sha256 then now() else terms_accepted_at end,
    membership_terms_version=btrim(p_terms_version),membership_terms_url=btrim(p_terms_url),
    privacy_notice_url=btrim(p_privacy_notice_url),membership_terms_sha256=p_terms_sha256
    where id=v_request_id and organisation_id=p_organisation_id and user_id=auth.uid() and terms_accepted_at is not null
    returning * into v_request;
  if not found then raise exception 'Membership agreement acceptance could not be recorded' using errcode='42501'; end if;
  return jsonb_set(result,'{request}',to_jsonb(v_request),true);
end; $$;
revoke all on function public.club_start_madhouse_public_joining_optional_home_location(
  uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,
  boolean,boolean,boolean,text,text,text,text,text,text
) from public,anon;
grant execute on function public.club_start_madhouse_public_joining_optional_home_location(
  uuid,uuid,uuid,text,text,text,text,date,text,text,text,text,text,text,
  boolean,boolean,boolean,text,text,text,text,text,text
) to authenticated;
