begin;

do $preflight$
begin
  if to_regclass('public.club_join_health_declaration_versions') is null
     or to_regclass('public.club_join_health_declaration_acceptances') is null
     or to_regclass('public.club_membership_join_requests') is null
     or to_regclass('public.club_memberships') is null
     or to_regclass('public.club_membership_holders') is null
     or to_regclass('public.club_madhouse_join_agreement_snapshots') is null
     or to_regclass('public.club_audit_events') is null then
    raise exception 'Madhouse health document prerequisites are missing';
  end if;
end;
$preflight$;

create table if not exists public.club_madhouse_health_processing_policy (
  organisation_id uuid primary key references public.club_organisations(id) on delete cascade,
  health_collection_enabled boolean not null default false,
  encrypted_answer_storage_enabled boolean not null default false,
  encrypted_email_delivery_enabled boolean not null default false,
  policy_version text not null,
  retention_days integer check(retention_days between 1 and 3650),
  updated_at timestamptz not null default now(),
  check(not health_collection_enabled or (policy_version<>'' and retention_days is not null)),
  check(not encrypted_answer_storage_enabled or (health_collection_enabled and retention_days is not null)),
  check(not encrypted_email_delivery_enabled or encrypted_answer_storage_enabled)
);

create table if not exists public.club_madhouse_health_screening_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  version text not null,
  title text not null,
  source_reference text not null,
  questions jsonb not null check(jsonb_typeof(questions)='array'),
  status text not null default 'draft' check(status in ('draft','published','retired')),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique(organisation_id,version),
  unique(id,organisation_id),
  check(status<>'published' or (approved_at is not null and jsonb_array_length(questions)>=5))
);

create table if not exists public.club_madhouse_health_screening_records (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  screening_version_id uuid not null,
  declaration_version_id uuid not null,
  idempotency_key uuid not null,
  answers_stored boolean not null,
  processing_policy_version text not null,
  storage_consent_at timestamptz,
  consent_withdrawn_at timestamptz,
  answers_ciphertext text,
  answers_iv text,
  answers_tag text,
  completed_at timestamptz not null default now(),
  join_request_id uuid,
  created_at timestamptz not null default now(),
  unique(organisation_id,user_id,idempotency_key),
  foreign key(screening_version_id,organisation_id)
    references public.club_madhouse_health_screening_versions(id,organisation_id) on delete restrict,
  foreign key(declaration_version_id,organisation_id)
    references public.club_join_health_declaration_versions(id,organisation_id) on delete restrict,
  foreign key(join_request_id,organisation_id)
    references public.club_membership_join_requests(id,organisation_id) on delete restrict,
  check((answers_stored and storage_consent_at is not null and answers_ciphertext is not null and answers_iv is not null and answers_tag is not null)
     or (not answers_stored and storage_consent_at is null and answers_ciphertext is null and answers_iv is null and answers_tag is null)),
  check(not answers_stored or (answers_ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$' and answers_iv ~ '^[A-Za-z0-9+/]{16}$' and answers_tag ~ '^[A-Za-z0-9+/]{22}==$'))
);

create index if not exists club_madhouse_health_record_user_idx
  on public.club_madhouse_health_screening_records(organisation_id,user_id,completed_at desc);
alter table public.club_madhouse_health_screening_records
  add column if not exists consent_withdrawn_at timestamptz;

create table if not exists public.club_madhouse_health_document_access_log (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.club_organisations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  screening_record_id uuid references public.club_madhouse_health_screening_records(id) on delete set null,
  document_kind text not null check(document_kind in ('parq','health_declaration','membership_terms')),
  action text not null check(action in ('view','download','email_attachment')),
  created_at timestamptz not null default now()
);

create or replace function public.club_preserve_madhouse_health_retention()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.retention_days is null and exists(select 1 from public.club_madhouse_health_screening_records r where r.organisation_id=old.organisation_id) then
    raise exception 'A retention period is required while Madhouse health records remain stored' using errcode='23514';
  end if;
  return new;
end; $$;
revoke all on function public.club_preserve_madhouse_health_retention() from public,anon,authenticated;
drop trigger if exists club_madhouse_health_retention_required on public.club_madhouse_health_processing_policy;
create trigger club_madhouse_health_retention_required before update of retention_days on public.club_madhouse_health_processing_policy
for each row execute function public.club_preserve_madhouse_health_retention();

alter table public.club_madhouse_health_processing_policy enable row level security;
alter table public.club_madhouse_health_screening_versions enable row level security;
alter table public.club_madhouse_health_screening_records enable row level security;
alter table public.club_madhouse_health_document_access_log enable row level security;
revoke all on public.club_madhouse_health_processing_policy, public.club_madhouse_health_screening_versions,
  public.club_madhouse_health_screening_records, public.club_madhouse_health_document_access_log from public, anon, authenticated;
grant select, insert, update on public.club_madhouse_health_processing_policy to service_role;
grant select, insert, update on public.club_madhouse_health_screening_versions to service_role;
grant select, insert, update on public.club_madhouse_health_screening_records to service_role;
grant select, insert on public.club_madhouse_health_document_access_log to service_role;

insert into public.club_madhouse_health_processing_policy(organisation_id,policy_version,retention_days)
select id,'madhouse-health-policy-v1',null
from public.club_organisations where slug='madhouse-gym'
on conflict(organisation_id) do nothing;

insert into public.club_join_health_declaration_versions(organisation_id,version,title,body,status,required_for_joining,approved_at,published_at)
select o.id,'madhouse-health-safety-2026-12-14-v1','Health, Safety and Exercise Declaration',
  'Health, Safety and Exercise Declaration'||E'\n\n'||
  'By accepting this declaration, I confirm that:'||E'\n\n'||
  '- I understand that physical exercise carries an inherent risk of injury.'||E'\n'||
  '- I am responsible for exercising within my own abilities and physical limitations.'||E'\n'||
  '- If I have a medical condition, injury, symptoms or any other concern that may affect my ability to exercise safely, I will seek appropriate medical advice before participating.'||E'\n'||
  '- I will stop exercising if I experience chest pain, dizziness, unusual shortness of breath, significant pain or other concerning symptoms.'||E'\n'||
  '- I will use equipment safely, follow gym rules and seek assistance where necessary.'||E'\n'||
  '- I understand that Madhouse Gym operates during unstaffed hours and that staff may not always be available to provide assistance.'||E'\n'||
  '- I will reassess my suitability to exercise if my health or circumstances change.'||E'\n\n'||
  'Nothing in this declaration excludes or restricts Madhouse Gym''s liability for negligence or affects my statutory rights.'||E'\n\n'||
  'I confirm that I have read, understood and accepted this health and safety declaration.',
  'published',true,now(),now()
from public.club_organisations o where o.slug='madhouse-gym'
on conflict(organisation_id,version) do nothing;

insert into public.club_madhouse_health_screening_versions(organisation_id,version,title,source_reference,questions,status,approved_at)
select o.id,'madhouse-readiness-original-v1','Madhouse exercise readiness screening',
  'Original, unvalidated screening informed by ACSM preparticipation screening concepts: https://acsm.org/wp-content/uploads/2024/12/ACSM-Certified-Personal-Trainer-Exam-Content-Outline.pdf#page=2. It is not PAR-Q+ and is not a diagnosis or medical clearance.',
  '[{"key":"cardiovascular_diagnosis","text":"Has a health professional ever told you that you have a heart or circulatory condition that may affect exercise?"},{"key":"chest_discomfort","text":"Do you experience chest discomfort during physical activity or at rest?"},{"key":"dizziness_or_fainting","text":"Have you recently experienced dizziness, fainting, or loss of consciousness that may affect exercise?"},{"key":"unusual_breathlessness","text":"Do you have unusual shortness of breath at rest or during light activity?"},{"key":"medical_condition","text":"Do you have a medical condition, injury, symptoms, or treatment that you are unsure how to manage safely during exercise?"},{"key":"movement_limitation","text":"Do you have a bone, joint, or movement problem that physical activity could make worse?"},{"key":"professional_advice","text":"Has a health professional advised you to exercise only under their guidance or to avoid particular activities?"}]'::jsonb,
  'published',now()
from public.club_organisations o where o.slug='madhouse-gym'
on conflict(organisation_id,version) do nothing;

create or replace function public.club_get_current_madhouse_health_screening(p_organisation_id uuid)
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('id',v.id,'version',v.version,'title',v.title,'source_reference',v.source_reference,'questions',v.questions,
    'encrypted_answer_storage_enabled',policy.encrypted_answer_storage_enabled,
    'health_answer_collection_enabled',policy.health_collection_enabled,
    'declaration_id',d.id,'declaration_version',d.version,'declaration_title',d.title,'declaration_body',d.body)
  from public.club_madhouse_health_screening_versions v
  join public.club_madhouse_health_processing_policy policy on policy.organisation_id=v.organisation_id
  join public.club_organisations o on o.id=v.organisation_id and o.active and o.slug='madhouse-gym'
  join public.club_join_health_declaration_versions d on d.organisation_id=v.organisation_id and d.status='published' and d.approved_at is not null
  where auth.uid() is not null and v.organisation_id=p_organisation_id and v.status='published' and v.approved_at is not null
  order by v.created_at desc,d.published_at desc limit 1;
$$;

create or replace function public.club_record_madhouse_health_screening(
  p_user_id uuid,p_organisation_id uuid,p_screening_version_id uuid,p_declaration_version_id uuid,
  p_idempotency_key uuid,p_answers_stored boolean,p_storage_consent boolean,
  p_answers_ciphertext text default null,p_answers_iv text default null,p_answers_tag text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_policy public.club_madhouse_health_processing_policy%rowtype; v_record public.club_madhouse_health_screening_records%rowtype; v_created boolean:=false;
begin
  if auth.role() is distinct from 'service_role' or p_user_id is null or not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null) then
    raise exception 'Verified server-side account context required' using errcode='42501';
  end if;
  if p_idempotency_key is null then raise exception 'Screening submission key is required' using errcode='22023'; end if;
  select * into v_policy from public.club_madhouse_health_processing_policy where organisation_id=p_organisation_id;
  if not found then raise exception 'Madhouse screening policy is unavailable' using errcode='42501'; end if;
  if p_answers_stored and (not v_policy.health_collection_enabled or not v_policy.encrypted_answer_storage_enabled or p_answers_ciphertext is null or p_answers_iv is null or p_answers_tag is null) then
    raise exception 'Encrypted answer storage is unavailable' using errcode='42501';
  end if;
  if p_answers_stored is distinct from coalesce(p_storage_consent,false) then
    raise exception 'Explicit health-answer storage consent is required' using errcode='22023';
  end if;
  if not p_answers_stored and (p_answers_ciphertext is not null or p_answers_iv is not null or p_answers_tag is not null) then
    raise exception 'Private self-screening cannot persist answers' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym' and active)
     or not exists(select 1 from public.club_madhouse_health_screening_versions where id=p_screening_version_id and organisation_id=p_organisation_id and status='published' and approved_at is not null)
     or not exists(select 1 from public.club_join_health_declaration_versions where id=p_declaration_version_id and organisation_id=p_organisation_id and status='published' and approved_at is not null) then
    raise exception 'Current Madhouse health document version is unavailable' using errcode='22023';
  end if;
  if p_screening_version_id is distinct from (select id from public.club_madhouse_health_screening_versions
      where organisation_id=p_organisation_id and status='published' and approved_at is not null order by created_at desc limit 1)
     or p_declaration_version_id is distinct from (select id from public.club_join_health_declaration_versions
      where organisation_id=p_organisation_id and status='published' and approved_at is not null order by published_at desc,created_at desc limit 1) then
    raise exception 'Madhouse health documents changed; refresh and review the current versions' using errcode='40001';
  end if;
  insert into public.club_madhouse_health_screening_records(organisation_id,user_id,screening_version_id,declaration_version_id,idempotency_key,
    answers_stored,processing_policy_version,storage_consent_at,answers_ciphertext,answers_iv,answers_tag)
  values(p_organisation_id,p_user_id,p_screening_version_id,p_declaration_version_id,p_idempotency_key,p_answers_stored,v_policy.policy_version,
    case when p_storage_consent then now() end,p_answers_ciphertext,p_answers_iv,p_answers_tag)
  on conflict(organisation_id,user_id,idempotency_key) do nothing
  returning * into v_record;
  v_created:=v_record.id is not null;
  if v_record.id is null then
    select * into v_record from public.club_madhouse_health_screening_records
      where organisation_id=p_organisation_id and user_id=p_user_id and idempotency_key=p_idempotency_key;
  end if;
  if v_record.id is null or v_record.screening_version_id is distinct from p_screening_version_id
     or v_record.declaration_version_id is distinct from p_declaration_version_id then
    raise exception 'A screening submission key was reused for different versions' using errcode='23505';
  end if;
  if v_created then
    insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
      values(p_organisation_id,p_user_id,'member','health.screening_completed','health_screening_record',v_record.id,
        jsonb_build_object('screening_version_id',p_screening_version_id,'answers_stored',p_answers_stored));
    update public.club_madhouse_health_screening_records set answers_stored=false,storage_consent_at=null,
      consent_withdrawn_at=coalesce(consent_withdrawn_at,now()),answers_ciphertext=null,answers_iv=null,answers_tag=null
      where organisation_id=p_organisation_id and user_id=p_user_id and id<>v_record.id and answers_stored;
    if found then
      insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
        values(p_organisation_id,p_user_id,'member','health.superseded_answers_deleted','health_screening_record',v_record.id,
          jsonb_build_object('reason','new_screening_completed'));
    end if;
  end if;
  return jsonb_build_object('id',v_record.id,'completed_at',v_record.completed_at,'answers_stored',v_record.answers_stored,
    'screening_version_id',v_record.screening_version_id);
end; $$;

create or replace function public.club_get_my_madhouse_health_documents(p_organisation_id uuid,p_action text default 'download')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_record public.club_madhouse_health_screening_records%rowtype; v_screen public.club_madhouse_health_screening_versions%rowtype;
  v_declaration public.club_join_health_declaration_versions%rowtype; v_terms public.club_madhouse_join_agreement_snapshots%rowtype; v_policy public.club_madhouse_health_processing_policy%rowtype;
begin
  if p_action is null or p_action not in ('view','download') then raise exception 'Invalid document access action' using errcode='22023'; end if;
  if auth.uid() is null or not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null)
     or not exists(select 1 from public.club_membership_holders h join public.club_memberships m on m.id=h.membership_id
       join public.club_organisations o on o.id=m.organisation_id where h.user_id=auth.uid() and m.organisation_id=p_organisation_id
       and o.slug='madhouse-gym' and m.status='active' and m.starts_at<=now() and (m.ends_at is null or m.ends_at>now())) then
    raise exception 'Active Madhouse membership required' using errcode='42501';
  end if;
  select * into v_policy from public.club_madhouse_health_processing_policy where organisation_id=p_organisation_id;
  if not found then raise exception 'Madhouse health documents are unavailable' using errcode='42501'; end if;
  select * into v_record from public.club_madhouse_health_screening_records where organisation_id=p_organisation_id and user_id=auth.uid()
    order by completed_at desc limit 1;
  if not found then raise exception 'Madhouse screening record is unavailable' using errcode='P0002'; end if;
  select * into v_screen from public.club_madhouse_health_screening_versions where id=v_record.screening_version_id and organisation_id=p_organisation_id;
  select * into v_declaration from public.club_join_health_declaration_versions where id=v_record.declaration_version_id and organisation_id=p_organisation_id;
  select * into v_terms from public.club_madhouse_join_agreement_snapshots where organisation_id=p_organisation_id
    and user_id=auth.uid() and join_request_id=v_record.join_request_id;
  insert into public.club_madhouse_health_document_access_log(organisation_id,user_id,screening_record_id,document_kind,action)
    values(p_organisation_id,auth.uid(),v_record.id,'parq',p_action),(p_organisation_id,auth.uid(),v_record.id,'health_declaration',p_action);
  if v_terms.id is not null then insert into public.club_madhouse_health_document_access_log(organisation_id,user_id,screening_record_id,document_kind,action)
    values(p_organisation_id,auth.uid(),v_record.id,'membership_terms',p_action); end if;
  return jsonb_build_object('user_id',auth.uid(),'record_id',v_record.id,'screening_version',v_screen.version,'screening_title',v_screen.title,
    'questions',v_screen.questions,'answers_stored',v_record.answers_stored,'processing_policy_version',v_record.processing_policy_version,'answers_ciphertext',v_record.answers_ciphertext,
    'answers_iv',v_record.answers_iv,'answers_tag',v_record.answers_tag,'completed_at',v_record.completed_at,
    'declaration_version',v_declaration.version,'declaration_title',v_declaration.title,'declaration_body',v_declaration.body,
    'terms_version',v_terms.agreement_version,'terms_content',v_terms.agreement_content,'terms_accepted_at',v_terms.accepted_at);
end; $$;

create or replace function public.club_attach_madhouse_health_screening_to_join(p_record_id uuid,p_join_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_record public.club_madhouse_health_screening_records%rowtype; v_request public.club_membership_join_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into v_request from public.club_membership_join_requests where id=p_join_request_id and user_id=auth.uid() for update;
  if not found then raise exception 'Joining request is unavailable' using errcode='42501'; end if;
  if not exists(select 1 from public.club_organisations where id=v_request.organisation_id and slug='madhouse-gym' and active) then
    raise exception 'Madhouse health screening can only attach to a Madhouse joining request' using errcode='42501';
  end if;
  select * into v_record from public.club_madhouse_health_screening_records
    where id=p_record_id and organisation_id=v_request.organisation_id and user_id=auth.uid() for update;
  if not found then raise exception 'Screening record is unavailable' using errcode='42501'; end if;
  if v_record.join_request_id is not null and v_record.join_request_id is distinct from p_join_request_id then
    raise exception 'Screening record is already linked to another application' using errcode='23505';
  end if;
  update public.club_madhouse_health_screening_records set join_request_id=p_join_request_id where id=v_record.id;
  return jsonb_build_object('linked',true,'id',v_record.id);
end; $$;

create or replace function public.club_purge_madhouse_health_screenings()
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_deleted integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Health retention requires service role' using errcode='42501'; end if;
  delete from public.club_madhouse_health_screening_records r
  using public.club_madhouse_health_processing_policy p, public.club_organisations o
  where p.organisation_id=r.organisation_id and p.retention_days is not null
    and o.id=r.organisation_id and o.slug='madhouse-gym'
    and r.created_at < now() - make_interval(days=>p.retention_days);
  get diagnostics v_deleted = row_count;
  delete from public.club_madhouse_health_document_access_log l
  using public.club_madhouse_health_processing_policy p, public.club_organisations o
  where p.organisation_id=l.organisation_id and p.retention_days is not null
    and o.id=l.organisation_id and o.slug='madhouse-gym'
    and l.created_at < now() - make_interval(days=>p.retention_days);
  return v_deleted;
end; $$;

create or replace function public.club_withdraw_madhouse_health_answer_storage(p_organisation_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare r public.club_madhouse_health_screening_records%rowtype; changed integer:=0;
begin
  if auth.uid() is null
     or not exists(select 1 from public.club_organisations where id=p_organisation_id and slug='madhouse-gym' and active)
     or not exists(select 1 from public.club_madhouse_health_screening_records x where x.organisation_id=p_organisation_id and x.user_id=auth.uid()) then
    raise exception 'Health screening record is unavailable' using errcode='42501';
  end if;
  update public.club_madhouse_health_screening_records set answers_stored=false,storage_consent_at=null,
    consent_withdrawn_at=coalesce(consent_withdrawn_at,now()),answers_ciphertext=null,answers_iv=null,answers_tag=null
    where organisation_id=p_organisation_id and user_id=auth.uid() and answers_stored;
  get diagnostics changed=row_count;
  insert into public.club_audit_events(organisation_id,actor_user_id,actor_role,action,target_type,target_id,metadata)
    select p_organisation_id,auth.uid(),'member','health.answer_storage_withdrawn','health_screening_record',r.id,
      jsonb_build_object('encrypted_answers_deleted',true)
    from public.club_madhouse_health_screening_records r where r.organisation_id=p_organisation_id and r.user_id=auth.uid()
    order by r.completed_at desc limit 1;
  return jsonb_build_object('withdrawn',true,'records_cleared',changed);
end; $$;

revoke all on function public.club_get_current_madhouse_health_screening(uuid) from public,anon;
revoke all on function public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text) from public,anon,authenticated;
revoke all on function public.club_get_my_madhouse_health_documents(uuid,text) from public,anon;
revoke all on function public.club_attach_madhouse_health_screening_to_join(uuid,uuid) from public,anon;
revoke all on function public.club_purge_madhouse_health_screenings() from public,anon,authenticated;
revoke all on function public.club_withdraw_madhouse_health_answer_storage(uuid) from public,anon;
grant execute on function public.club_get_current_madhouse_health_screening(uuid) to authenticated;
grant execute on function public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text) to service_role;
grant execute on function public.club_get_my_madhouse_health_documents(uuid,text) to authenticated;
grant execute on function public.club_attach_madhouse_health_screening_to_join(uuid,uuid) to authenticated;
grant execute on function public.club_purge_madhouse_health_screenings() to service_role;
grant execute on function public.club_withdraw_madhouse_health_answer_storage(uuid) to authenticated;

do $postflight$
begin
  if not exists(select 1 from public.club_organisations where slug='madhouse-gym' and active)
     or not exists(select 1 from public.club_madhouse_health_processing_policy p join public.club_organisations o on o.id=p.organisation_id where o.slug='madhouse-gym')
     or not exists(select 1 from public.club_madhouse_health_screening_versions v join public.club_organisations o on o.id=v.organisation_id where o.slug='madhouse-gym' and v.version='madhouse-readiness-original-v1' and v.status='published' and v.approved_at is not null)
     or not exists(select 1 from public.club_join_health_declaration_versions d join public.club_organisations o on o.id=d.organisation_id where o.slug='madhouse-gym' and d.version='madhouse-health-safety-2026-12-14-v1' and d.status='published' and d.approved_at is not null)
     or not (select relrowsecurity from pg_class where oid='public.club_madhouse_health_screening_records'::regclass)
     or has_table_privilege('authenticated','public.club_madhouse_health_screening_records','select')
     or has_table_privilege('authenticated','public.club_madhouse_health_document_access_log','select')
     or has_function_privilege('anon','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or has_function_privilege('authenticated','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or not has_function_privilege('authenticated','public.club_get_my_madhouse_health_documents(uuid,text)','execute')
     or not has_function_privilege('service_role','public.club_record_madhouse_health_screening(uuid,uuid,uuid,uuid,uuid,boolean,boolean,text,text,text)','execute')
     or not has_function_privilege('service_role','public.club_purge_madhouse_health_screenings()','execute')
     or not has_function_privilege('authenticated','public.club_get_current_madhouse_health_screening(uuid)','execute') then
    raise exception 'Madhouse health privacy postflight failed';
  end if;
end;
$postflight$;

commit;
