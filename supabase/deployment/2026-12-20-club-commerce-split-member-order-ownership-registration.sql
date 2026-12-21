-- Run only after the ownership-forward migration and its postflight succeeded.
-- This registers the new follow-up only; the already-applied dynamic-pricing
-- migration is deliberately not repeated or re-registered here.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $preflight$
declare
  v_name constant text := 'supabase/migrations/2026-12-20-club-commerce-split-member-order-ownership.sql';
  v_checksum constant text := 'c012801e5a5277ef58237877f8a970c75585c839c1dbf0fefd2c3a4593ad8c6f';
  v_fn text;
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null then
    raise exception 'Shop split ownership registration prerequisites are missing';
  end if;
  v_fn:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);
  if (select count(*) from regexp_matches(v_fn,'if found and o\.user_id is null and o\.organisation_id=p_organisation_id','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'where id=o\.id and organisation_id=p_organisation_id and user_id is null','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.channel<>''member_app''','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.location_id is distinct from p_location_id','g'))<>2
     or position('o.subtotal_minor<>expected' in v_fn)=0
     or position('o.total_minor<>o.subtotal_minor-o.discount_minor' in v_fn)=0
     or position('o.discount_minor<0' in v_fn)=0
     or position('o.discount_minor>o.subtotal_minor' in v_fn)=0
     or position('p_balance_amount_minor>=o.total_minor' in v_fn)=0
     or position('o.created_by=auth.uid()' in v_fn)=0
     or position('o.user_id is distinct from auth.uid()' in v_fn)=0
     or not has_function_privilege('authenticated','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('anon','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('public','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute') then
    raise exception 'Installed member split ownership, pricing, or permissions do not match the correction';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Shop split ownership migration checksum conflict';
  end if;
end;
$preflight$;

insert into public.r12_schema_migrations(migration_name,checksum,source,note)
values (
  'supabase/migrations/2026-12-20-club-commerce-split-member-order-ownership.sql',
  'c012801e5a5277ef58237877f8a970c75585c839c1dbf0fefd2c3a4593ad8c6f',
  'manual-supabase-sql-editor',
  'Member Shop split retries can attach only the same actor-created unowned member_app order'
)
on conflict(migration_name) do nothing;

do $postflight$
begin
  if not exists(
    select 1 from public.r12_schema_migrations
    where migration_name='supabase/migrations/2026-12-20-club-commerce-split-member-order-ownership.sql'
      and checksum='c012801e5a5277ef58237877f8a970c75585c839c1dbf0fefd2c3a4593ad8c6f'
  ) then
    raise exception 'Shop split ownership migration registration failed';
  end if;
end;
$postflight$;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-20-club-commerce-split-member-order-ownership.sql';
commit;
