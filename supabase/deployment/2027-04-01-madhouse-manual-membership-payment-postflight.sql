-- Read-only structural postflight. Run after the migration, before registration.
do $$
declare allocation_def text; detail_def text;
begin
  if to_regclass('public.club_manual_membership_payment_receipts') is null
    or to_regclass('public.club_manual_membership_payment_allocations') is null
    or not (select relrowsecurity from pg_class where oid='public.club_manual_membership_payment_receipts'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.club_manual_membership_payment_allocations'::regclass) then
    raise exception 'Manual membership payment tables or RLS are missing';
  end if;
  allocation_def:=pg_get_functiondef('public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)'::regprocedure);
  detail_def:=pg_get_functiondef('public.club_get_membership_management_detail(uuid,uuid)'::regprocedure);
  if to_regprocedure('public.club_list_member_membership_management_details(uuid,uuid)') is null then
    raise exception 'Membership history detail list function is missing';
  end if;
  if position('payments.record_cash' in allocation_def)=0 or position('memberships.manage' in allocation_def)=0
    or position('external_card' in allocation_def)=0 or position('bank_transfer' in allocation_def)=0
    or position('allocated_total+p_amount_minor>receipt.amount_minor' in allocation_def)=0
    or position('next_period_start' in allocation_def)=0 or position('membership.manual_payment_allocated' in allocation_def)=0
    or position('manual_allocation' in detail_def)=0 then
    raise exception 'Manual membership payment function definitions are incomplete';
  end if;
  if not has_function_privilege('authenticated','public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)','execute')
    or has_function_privilege('anon','public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)','execute')
    or has_function_privilege('public','public.club_record_manual_membership_payment_allocation(uuid,uuid,uuid,uuid,text,integer,integer,date,date,date,text,text,text)','execute') then
    raise exception 'Manual membership payment function grants are unsafe';
  end if;
  if not has_function_privilege('authenticated','public.club_list_member_membership_management_details(uuid,uuid)','execute') then
    raise exception 'Membership history detail list grant is missing';
  end if;
end $$;

select 'Manual membership receipt and allocation schema, installed function definitions, RLS and grants verified' as result;
