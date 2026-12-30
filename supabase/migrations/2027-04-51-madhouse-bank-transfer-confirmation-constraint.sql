begin;
set local lock_timeout='5s';

do $preflight$
declare check_count integer;
begin
  if to_regclass('public.club_membership_counter_payments') is null then
    raise exception 'Membership counter-payment table is missing';
  end if;
  select count(*) into check_count from pg_constraint
    where conrelid='public.club_membership_counter_payments'::regclass and contype='c'
      and pg_get_constraintdef(oid) ilike '%bank_transfer%'
      and pg_get_constraintdef(oid) ilike '%membership_id%'
      and pg_get_constraintdef(oid) ilike '%provisional_expires_at%';
  if check_count>1 then raise exception 'Multiple BACS membership constraints require review'; end if;
end;
$preflight$;

do $replace_constraint$
declare existing_name text;
begin
  select conname into existing_name from pg_constraint
    where conrelid='public.club_membership_counter_payments'::regclass and contype='c'
      and pg_get_constraintdef(oid) ilike '%bank_transfer%'
      and pg_get_constraintdef(oid) ilike '%membership_id%'
      and pg_get_constraintdef(oid) ilike '%provisional_expires_at%'
    limit 1;
  if existing_name is not null then
    execute format('alter table public.club_membership_counter_payments drop constraint %I',existing_name);
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.club_membership_counter_payments'::regclass
      and conname='club_membership_counter_payment_bacs_no_provisional_check') then
    alter table public.club_membership_counter_payments
      add constraint club_membership_counter_payment_bacs_no_provisional_check
      check(method<>'bank_transfer' or provisional_expires_at is null) not valid;
  end if;
  alter table public.club_membership_counter_payments validate constraint club_membership_counter_payment_bacs_no_provisional_check;
end;
$replace_constraint$;

commit;
