-- Add bounded retry scheduling and a lease timestamp to the existing Apparel
-- email outbox. This does not create a second queue or change email content.
begin;

do $preflight$
begin
  if to_regclass('public.club_madhouse_apparel_email_outbox') is null then
    raise exception 'Madhouse Apparel email outbox is missing';
  end if;
end;
$preflight$;

alter table public.club_madhouse_apparel_email_outbox
  add column if not exists next_attempt_at timestamptz,
  add column if not exists last_error_code text;

create index if not exists club_madhouse_apparel_email_outbox_retry_idx
  on public.club_madhouse_apparel_email_outbox(next_attempt_at,created_at)
  where state in ('queued','failed','sending');

commit;
