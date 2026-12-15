-- Read-only acceptance for the explicit Active Sports exception acknowledgement.
do $postflight$
declare missing_columns text[];
begin
 if to_regclass('public.club_active_sports_stock_actions') is null
    or to_regclass('public.club_active_sports_stock_action_events') is null then
   raise exception 'Active Sports stock exception migration is not installed';
 end if;
 select array_agg(required.column_name order by required.column_name) into missing_columns
 from (values ('acknowledged_at'),('acknowledged_by')) required(column_name)
 where not exists (
   select 1 from information_schema.columns c
   where c.table_schema='public' and c.table_name='club_active_sports_stock_actions'
     and c.column_name=required.column_name
 );
 if coalesce(array_length(missing_columns,1),0)>0 then
   raise exception 'Missing acknowledgement columns: %',missing_columns;
 end if;
 if to_regprocedure('public.club_acknowledge_active_sports_stock_action(uuid,text)') is null
    or to_regprocedure('public.club_list_active_sports_stock_actions(uuid,boolean)') is null then
   raise exception 'Active Sports acknowledgement RPC contract is incomplete';
 end if;
 if not has_function_privilege('authenticated','public.club_acknowledge_active_sports_stock_action(uuid,text)','EXECUTE')
    or has_function_privilege('anon','public.club_acknowledge_active_sports_stock_action(uuid,text)','EXECUTE')
    or exists(
      select 1 from pg_proc p cross join lateral aclexplode(p.proacl) a
      where p.oid='public.club_acknowledge_active_sports_stock_action(uuid,text)'::regprocedure
        and a.grantee=0 and a.privilege_type='EXECUTE'
    ) then
   raise exception 'Active Sports acknowledgement RPC grants are incorrect';
 end if;
end $postflight$;

select 'Active Sports exception acknowledgement schema and grants verified' as result;
