-- Read-only Production postflight. Run after the additive migration and before
-- registering its checksum or deploying the webhook code.
select
  to_regclass('public.club_stripe_webhook_classifications') as classification_ledger,
  to_regprocedure('public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)') as classification_rpc,
  coalesce((select relrowsecurity from pg_class where oid='public.club_stripe_webhook_classifications'::regclass),false) as rls_enabled,
  has_table_privilege('anon','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE') as anon_table_access,
  has_table_privilege('authenticated','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE') as authenticated_table_access,
  has_table_privilege('service_role','public.club_stripe_webhook_classifications','SELECT,INSERT,UPDATE,DELETE') as service_role_table_access,
  exists (select 1 from pg_constraint c
    where c.conrelid='public.club_stripe_webhook_classifications'::regclass and c.contype='u'
      and pg_get_constraintdef(c.oid) like '%UNIQUE (merchant_entity, processing_context, provider_event_key)%') as context_scoped_unique_key,
  exists (select 1 from pg_constraint c
    where c.conrelid='public.club_stripe_webhook_classifications'::regclass and c.contype='c'
      and pg_get_constraintdef(c.oid) like '%^cs_(test|live)_[A-Za-z0-9]+$%') as checkout_id_format_constraint,
  has_function_privilege('anon','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE') as anon_rpc_execute,
  has_function_privilege('authenticated','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE') as authenticated_rpc_execute,
  has_function_privilege('service_role','public.club_record_stripe_webhook_classification(text,text,text,text,text,text,text,uuid,timestamptz,text,integer)','EXECUTE') as service_role_rpc_execute;

select migration_name,checksum,source,applied_at,note
from public.r12_schema_migrations
where migration_name='supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql';

select classification,stripe_event_type,count(*) as classified_event_count
from public.club_stripe_webhook_classifications
group by classification,stripe_event_type
order by classification,stripe_event_type;
