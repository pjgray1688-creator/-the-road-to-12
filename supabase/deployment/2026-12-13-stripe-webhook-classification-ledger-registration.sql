-- Run only after the migration was applied and the independent postflight passed.
begin;
do $register_stripe_webhook_classification$
declare
  v_name constant text:='supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql';
  v_checksum constant text:='dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de';
  v_existing text;
begin
  if to_regclass('public.r12_schema_migrations') is null
     or to_regclass('public.club_stripe_webhook_classifications') is null
     or to_regprocedure('public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)') is null
     or not coalesce((select relrowsecurity from pg_class where oid='public.club_stripe_webhook_classifications'::regclass),false)
     or has_table_privilege('anon','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('service_role','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE')
     or not exists (
       select 1 from pg_constraint c
       where c.conrelid='public.club_stripe_webhook_classifications'::regclass and c.contype='u'
         and pg_get_constraintdef(c.oid) like '%UNIQUE (merchant_entity, processing_context, provider_event_key)%'
     )
     or not exists (
       select 1 from pg_constraint c
       where c.conrelid='public.club_stripe_webhook_classifications'::regclass and c.contype='c'
         and pg_get_constraintdef(c.oid) like '%stripe_object_id%'
         and pg_get_constraintdef(c.oid) like '%^cs_(test|live)_[A-Za-z0-9]+$%'
     )
     or has_function_privilege('anon','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE')
     or has_function_privilege('authenticated','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE')
     or not has_function_privilege('service_role','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE') then
    raise exception 'Stripe webhook classification postflight failed; migration was not registered';
  end if;
  select checksum into v_existing from public.r12_schema_migrations where migration_name=v_name;
  if v_existing is not null and v_existing<>v_checksum then
    raise exception 'Stripe webhook classification migration checksum mismatch';
  end if;
  insert into public.r12_schema_migrations(migration_name,checksum,source,note)
  values(v_name,v_checksum,'manual-forward-hotfix','Durable classification of signed external and misrouted Stripe webhook events')
  on conflict(migration_name) do nothing;
end;
$register_stripe_webhook_classification$;
commit;

select migration_name,checksum,source,applied_at
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql';
