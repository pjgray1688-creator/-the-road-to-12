-- Finance-only point-in-time outstanding Glow Zone minute liability.
begin;
set local lock_timeout='5s';
do $preflight$
begin
 if to_regclass('public.club_service_credit_lots') is null then
   raise exception 'Glow Zone credit lot ledger is unavailable';
 end if;
end $preflight$;
create or replace function public.club_get_madhouse_outstanding_glow_minutes(p_organisation_id uuid,p_location_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare total_minutes bigint; lot_count bigint; unassigned_minutes bigint;
begin
 if auth.uid() is null or not public.club_capability_allowed(p_organisation_id,auth.uid(),'finance.view') then
   raise exception 'Finance access is not permitted' using errcode='42501';
 end if;
 if p_organisation_id<>'fa44592a-1593-4ad3-a621-63a4a4bcbceb'::uuid then
   raise exception 'This balance is Madhouse-specific' using errcode='22023';
 end if;
 if p_location_id is not null and not exists(select 1 from public.club_locations where id=p_location_id and organisation_id=p_organisation_id and active) then
   raise exception 'Selected venue is unavailable' using errcode='22023';
 end if;
 select coalesce(sum(l.remaining_quantity),0),count(*) filter(where l.remaining_quantity>0),
   coalesce(sum(l.remaining_quantity) filter(where l.location_id is null),0)
 into total_minutes,lot_count,unassigned_minutes
 from public.club_service_credit_lots l
 where l.organisation_id=p_organisation_id and l.credit_key='sunbed_minutes'
   and l.remaining_quantity>0 and (l.expires_at is null or l.expires_at>now())
   and (p_location_id is null or l.location_id=p_location_id);
 return jsonb_build_object('minutes',total_minutes,'lot_count',lot_count,'unassigned_minutes',unassigned_minutes,'as_of',now(),'venue_scoped',p_location_id is not null);
end $$;
alter function public.club_get_madhouse_outstanding_glow_minutes(uuid,uuid) owner to postgres;
revoke all on function public.club_get_madhouse_outstanding_glow_minutes(uuid,uuid) from public,anon;
grant execute on function public.club_get_madhouse_outstanding_glow_minutes(uuid,uuid) to authenticated;
do $postflight$
begin
 if has_function_privilege('anon','public.club_get_madhouse_outstanding_glow_minutes(uuid,uuid)','execute') then
   raise exception 'Anonymous Glow Zone liability access is enabled';
 end if;
end $postflight$;
commit;
