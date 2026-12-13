-- The first isolated acceptance correction was already executed on the pinned
-- project, but its runner registration omitted the source checksum. Repair
-- only that exact isolated ledger entry after verifying it is still `undefined`.
begin;
do $repair_checksum$
declare recorded text; expected constant text:='616c204ee9a5b00ae32d5ab7a0aeeca009c507f32877ee88f3ed5c77c0264576';
begin
  select checksum into recorded from public.r12_schema_migrations
    where migration_name='2027-03-15-madhouse-stripe-acceptance-corrections.sql' for update;
  if recorded is distinct from 'undefined' and recorded is distinct from expected then
    raise exception 'Isolated acceptance correction checksum changed unexpectedly';
  end if;
  update public.r12_schema_migrations set checksum=expected
    where migration_name='2027-03-15-madhouse-stripe-acceptance-corrections.sql' and checksum='undefined';
end;
$repair_checksum$;
commit;
