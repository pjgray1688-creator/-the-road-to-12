-- Restore a member's existing date of birth to their own operational profile.
-- This only adds a field to the response; it does not alter customer data.
begin;
set local lock_timeout='5s';

do $profile_dob$
declare definition text;
  needle text:='''email'',c.email,''phone'',c.phone,''status'',c.status';
  replacement text:='''email'',c.email,''phone'',c.phone,''date_of_birth'',case when p_organisation_id=''fa44592a-1593-4ad3-a621-63a4a4bcbceb''::uuid and auth.uid()=p_user_id then c.date_of_birth end,''status'',c.status';
begin
  if to_regclass('public.club_customers') is null
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='club_customers' and column_name='date_of_birth')
    or to_regprocedure('public.club_get_member_operational_profile(uuid,uuid)') is null then
    raise exception 'Member profile date-of-birth prerequisites are missing';
  end if;
  select pg_get_functiondef('public.club_get_member_operational_profile(uuid,uuid)'::regprocedure) into definition;
  if position(replacement in definition)=0 then
    if position(needle in definition)=0 then raise exception 'Member profile customer response changed'; end if;
    execute replace(definition,needle,replacement);
  end if;
end;
$profile_dob$;

do $profile_dob_postflight$
declare definition text;
begin
  select pg_get_functiondef('public.club_get_member_operational_profile(uuid,uuid)'::regprocedure) into definition;
  if position('date_of_birth' in definition)=0 or position('auth.uid()=p_user_id' in definition)=0
    or position('fa44592a-1593-4ad3-a621-63a4a4bcbceb' in definition)=0 then
    raise exception 'Member profile date of birth is not returned';
  end if;
end;
$profile_dob_postflight$;

commit;
