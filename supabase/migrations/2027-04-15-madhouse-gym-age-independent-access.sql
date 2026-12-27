-- DOB and age rules apply to Glow Zone services, not Madhouse gym entry.
-- Preserve the shared function's existing rules for every other organisation.
begin;
set local lock_timeout = '5s';

do $madhouse_age_scope$
declare
  definition text;
  door_gate text := 'if is_door_controlled then';
  eligible_gate text := 'membership_valid and is_door_controlled and age_state=''adult'' and blocked_reason is null';
  madhouse_org constant text := 'fa44592a-1593-4ad3-a621-63a4a4bcbceb';
begin
  if to_regprocedure('public.club_access_safety_facts(uuid,uuid,uuid,timestamptz)') is null then
    raise exception 'Club access safety function is missing';
  end if;

  select pg_get_functiondef('public.club_access_safety_facts(uuid,uuid,uuid,timestamptz)'::regprocedure)
    into definition;

  if position('is_door_controlled and p_organisation_id <> ''' || madhouse_org || '''::uuid' in definition) = 0 then
    if length(definition) - length(replace(definition, door_gate, '')) <> length(door_gate) then
      raise exception 'Expected one unchanged door age gate; refusing an unreviewed function rewrite';
    end if;
    definition := replace(definition, door_gate,
      'if is_door_controlled and p_organisation_id <> ''' || madhouse_org || '''::uuid then');
  end if;

  if position('p_organisation_id = ''' || madhouse_org || '''::uuid or age_state=''adult''' in definition) = 0 then
    if length(definition) - length(replace(definition, eligible_gate, '')) <> length(eligible_gate) then
      raise exception 'Expected one unchanged 24-hour adult gate; refusing an unreviewed function rewrite';
    end if;
    definition := replace(definition, eligible_gate,
      'membership_valid and is_door_controlled and (p_organisation_id = ''' || madhouse_org || '''::uuid or age_state=''adult'') and blocked_reason is null');
  end if;

  if position('is_door_controlled and p_organisation_id <> ''' || madhouse_org || '''::uuid' in definition) = 0
    or position('p_organisation_id = ''' || madhouse_org || '''::uuid or age_state=''adult''' in definition) = 0 then
    raise exception 'Madhouse gym access age exemption did not apply';
  end if;

  execute definition;
end;
$madhouse_age_scope$;

commit;
