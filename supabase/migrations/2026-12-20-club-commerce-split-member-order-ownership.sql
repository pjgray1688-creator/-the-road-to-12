-- Match the guarded member-owned order behaviour used by the canonical
-- club_begin_stripe_commerce_attempt RPC on the Balance + card split path.
-- Only an unowned, pending member_app order created by this same Auth user can
-- be attached. Another member's order, another channel or another location
-- continues to fail closed.
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

do $preflight$
begin
  if to_regclass('public.club_orders') is null
     or to_regprocedure('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)') is null then
    raise exception 'Member split order ownership prerequisites are missing';
  end if;
end;
$preflight$;

do $ownership_patch$
declare
  v_fn text;
  v_prior_select_old text := $re$select\s+\*\s+into\s+o\s+from\s+public\.club_orders\s+where\s+id\s*=\s*prior\.order_id\s+and\s+organisation_id\s*=\s*p_organisation_id\s+for\s+update;$re$;
  v_new_select_old text := $re$select\s+\*\s+into\s+o\s+from\s+public\.club_orders\s+where\s+id\s*=\s*\(order_result->'order'->>'id'\)::uuid\s+for\s+update;$re$;
  v_prior_select_new text := $patch$select * into o from public.club_orders where id=prior.order_id and organisation_id=p_organisation_id for update;
    if found and o.user_id is null and o.organisation_id=p_organisation_id
       and o.channel='member_app' and o.location_id is not distinct from p_location_id
       and o.status='pending_payment' and o.created_by=auth.uid() then
      update public.club_orders set user_id=auth.uid(),updated_at=now()
        where id=o.id and organisation_id=p_organisation_id and user_id is null
          and created_by=auth.uid() and channel='member_app'
          and location_id is not distinct from p_location_id and status='pending_payment'
        returning * into o;
    end if;$patch$;
  v_new_select_new text := $patch$select * into o from public.club_orders where id=(order_result->'order'->>'id')::uuid for update;
    if found and o.user_id is null and o.organisation_id=p_organisation_id
       and o.channel='member_app' and o.location_id is not distinct from p_location_id
       and o.status='pending_payment' and o.created_by=auth.uid() then
      update public.club_orders set user_id=auth.uid(),updated_at=now()
        where id=o.id and organisation_id=p_organisation_id and user_id is null
          and created_by=auth.uid() and channel='member_app'
          and location_id is not distinct from p_location_id and status='pending_payment'
        returning * into o;
    end if;$patch$;
  v_order_guard_old text := $re$o\.id\s+is\s+null\s+or\s+o\.user_id\s+is\s+distinct\s+from\s+auth\.uid\(\)$re$;
  v_order_guard_new text := $patch$not found or o.organisation_id is distinct from p_organisation_id
       or o.user_id is distinct from auth.uid() or o.channel<>'member_app'
       or o.location_id is distinct from p_location_id$patch$;
  v_count integer;
begin
  v_fn:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);

  select count(*) into v_count from regexp_matches(v_fn,v_prior_select_old,'g');
  if v_count=1 then
    v_fn:=regexp_replace(v_fn,v_prior_select_old,v_prior_select_new,'g');
  elsif position('id=prior.order_id' in v_fn)=0
        or (select count(*) from regexp_matches(v_fn,'if found and o\.user_id is null and o\.organisation_id=p_organisation_id','g'))<>2 then
    raise exception 'Saved split order ownership site does not match the reviewed function';
  end if;

  select count(*) into v_count from regexp_matches(v_fn,v_new_select_old,'g');
  if v_count=1 then
    v_fn:=regexp_replace(v_fn,v_new_select_old,v_new_select_new,'g');
  elsif position('id=(order_result->''order''->>''id'')::uuid' in v_fn)=0
        or (select count(*) from regexp_matches(v_fn,'if found and o\.user_id is null and o\.organisation_id=p_organisation_id','g'))<>2 then
    raise exception 'New split order ownership site does not match the reviewed function';
  end if;

  select count(*) into v_count from regexp_matches(v_fn,v_order_guard_old,'g');
  if v_count=2 then
    v_fn:=regexp_replace(v_fn,v_order_guard_old,v_order_guard_new,'g');
  else
    select count(*) into v_count from regexp_matches(v_fn,'not found or o\.organisation_id is distinct from p_organisation_id\s+or o\.user_id is distinct from auth\.uid\(\) or o\.channel<>''member_app''\s+or o\.location_id is distinct from p_location_id','g');
    if v_count<>2 then raise exception 'Split order ownership checks do not match the reviewed function'; end if;
  end if;

  if (select count(*) from regexp_matches(v_fn,'if found and o\.user_id is null and o\.organisation_id=p_organisation_id','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.channel<>''member_app''','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.location_id is distinct from p_location_id','g'))<>2
     or position('o.subtotal_minor<>expected' in v_fn)=0
     or position('o.total_minor<>o.subtotal_minor-o.discount_minor' in v_fn)=0
     or position('o.discount_minor<0' in v_fn)=0
     or position('o.discount_minor>o.subtotal_minor' in v_fn)=0
     or position('o.user_id is distinct from auth.uid()' in v_fn)=0
     or position('o.created_by=auth.uid()' in v_fn)=0
     or position('o.status=''pending_payment''' in v_fn)=0
     or position('club_create_commerce_order' in v_fn)=0
     or position('club_reserve_order_stock' in v_fn)=0 then
    raise exception 'Split order ownership or canonical payable checks failed preflight';
  end if;

  execute v_fn;
end;
$ownership_patch$;

do $postflight$
declare v_fn text;
begin
  v_fn:=pg_get_functiondef('public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)'::regprocedure);
  if (select count(*) from regexp_matches(v_fn,'if found and o\.user_id is null and o\.organisation_id=p_organisation_id','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'where id=o\.id and organisation_id=p_organisation_id and user_id is null','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.channel<>''member_app''','g'))<>2
     or (select count(*) from regexp_matches(v_fn,'o\.location_id is distinct from p_location_id','g'))<>2
     or position('o.subtotal_minor<>expected' in v_fn)=0
     or position('o.total_minor<>o.subtotal_minor-o.discount_minor' in v_fn)=0
     or position('p_balance_amount_minor>=o.total_minor' in v_fn)=0
     or position('o.created_by=auth.uid()' in v_fn)=0
     or position('o.user_id is distinct from auth.uid()' in v_fn)=0
     or not has_function_privilege('authenticated','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('anon','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute')
     or has_function_privilege('public','public.club_begin_stripe_commerce_split_attempt(uuid,uuid,jsonb,integer,text)','execute') then
    raise exception 'Member split order ownership postflight failed';
  end if;
end;
$postflight$;
commit;
