-- READ ONLY. Review every exact-email candidate, including accounts created
-- after the initial incident query. No rows are modified by this script.
with org as (
  select id from public.club_organisations where slug='madhouse-gym' and active
), verified as (
  select u.id user_id,lower(btrim(u.email)) email,u.email_confirmed_at
  from auth.users u where u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
), match_counts as (
  select lower(btrim(c.email)) email,count(*) customer_count,
    count(*) filter(where c.user_id is null) unlinked_count,
    count(*) filter(where c.user_id is not null) linked_count
  from public.club_customers c join org on org.id=c.organisation_id
  group by lower(btrim(c.email))
)
select c.id customer_id,c.display_name,c.email,u.user_id,u.email_confirmed_at,
  coalesce(mc.customer_count,0) customer_records_for_email,
  exists(select 1 from public.club_customers other join org on org.id=other.organisation_id
    where other.user_id=u.user_id and other.id<>c.id) account_link_conflict,
  public.club_imported_member_email_is_ambiguous(c.organisation_id,c.id,lower(btrim(c.email))) shared_or_import_ambiguous,
  case
    when coalesce(mc.customer_count,0)<>1 then 'manual_duplicate_email_review'
    when c.user_id is not null and c.user_id<>u.user_id then 'already_linked_elsewhere'
    when exists(select 1 from public.club_customers other join org on org.id=other.organisation_id
      where other.user_id=u.user_id and other.id<>c.id) then 'account_link_conflict'
    when public.club_imported_member_email_is_ambiguous(c.organisation_id,c.id,lower(btrim(c.email))) then 'household_or_shared_email_review'
    when c.user_id=u.user_id then 'already_linked'
    else 'eligible_for_canonical_verified_claim'
  end recovery_state
from public.club_customers c join org on org.id=c.organisation_id
join verified u on u.email=lower(btrim(c.email))
left join match_counts mc on mc.email=u.email
order by recovery_state,c.display_name,c.id;
