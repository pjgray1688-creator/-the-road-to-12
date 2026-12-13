-- READ ONLY Production diagnostic. Run in Supabase SQL Editor as postgres.
-- Replace the placeholder with the Auth UUID of an active Madhouse owner or
-- gym_admin. The function calls run with that verified identity, while this
-- SQL Editor session reads rows only to aggregate results.
-- Output is limited to per-venue counts; no member names, emails or UUIDs.
begin;
set transaction read only;
select set_config('request.jwt.claim.sub','<active-madhouse-manager-auth-uuid>',true);
select set_config('request.jwt.claim.role','authenticated',true);

with active_members as materialized (
  select distinct m.user_id
  from public.club_members m
  where m.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and m.active and m.role='member' and m.user_id is not null
), active_locations as materialized (
  select l.id,l.name
  from public.club_locations l
  where l.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid
    and l.active
), eligibility as materialized (
  select l.name location_name,m.user_id,
    coalesce((result.value->>'allowed')::boolean,false) allowed,
    coalesce(result.value->>'reason','eligible') reason
  from active_locations l
  cross join active_members m
  cross join lateral (select public.club_check_member_location_access(
    'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid,m.user_id,l.id,now()
  ) value) result
)
select location_name,
  case when allowed then 'eligible' else reason end eligibility_reason,
  count(distinct user_id)::bigint member_count
from eligibility
group by location_name,case when allowed then 'eligible' else reason end
order by location_name,eligibility_reason;

rollback;
