-- Persistent throttling for the custom SMTP OTP flow, which generates Auth
-- links server-side and therefore does not use Supabase's email-send limiter.
create table if not exists public.club_madhouse_join_otp_rate_events (
  id bigint generated always as identity primary key,
  scope text not null check (scope in ('email','ip')),
  key_digest text not null check (key_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists club_madhouse_join_otp_rate_events_lookup_idx
  on public.club_madhouse_join_otp_rate_events(scope,key_digest,created_at desc);
alter table public.club_madhouse_join_otp_rate_events enable row level security;
revoke all on public.club_madhouse_join_otp_rate_events from public,anon,authenticated;

create or replace function public.club_consume_madhouse_join_otp_rate_limit(p_email_digest text,p_ip_digest text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare email_count integer; ip_count integer;
begin
  if auth.role() is distinct from 'service_role'
    or coalesce(p_email_digest,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_ip_digest,'') !~ '^[0-9a-f]{64}$' then
    raise exception 'OTP throttle unavailable' using errcode='42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('madhouse-otp-email:'||p_email_digest,0));
  perform pg_advisory_xact_lock(hashtextextended('madhouse-otp-ip:'||p_ip_digest,0));
  select count(*) into email_count from public.club_madhouse_join_otp_rate_events
    where scope='email' and key_digest=p_email_digest and created_at>now()-interval '15 minutes';
  select count(*) into ip_count from public.club_madhouse_join_otp_rate_events
    where scope='ip' and key_digest=p_ip_digest and created_at>now()-interval '15 minutes';
  if email_count>=3 or ip_count>=10 then return false; end if;
  if (select count(*) from public.club_madhouse_join_otp_rate_events
      where scope='email' and key_digest=p_email_digest and created_at>now()-interval '1 hour')>=10 then
    return false;
  end if;
  insert into public.club_madhouse_join_otp_rate_events(scope,key_digest)
    values ('email',p_email_digest),('ip',p_ip_digest);
  delete from public.club_madhouse_join_otp_rate_events where created_at<now()-interval '1 day';
  return true;
end; $$;
revoke all on function public.club_consume_madhouse_join_otp_rate_limit(text,text) from public,anon,authenticated;
grant execute on function public.club_consume_madhouse_join_otp_rate_limit(text,text) to service_role;
