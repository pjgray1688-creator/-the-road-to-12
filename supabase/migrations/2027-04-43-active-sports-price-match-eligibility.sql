-- Price matching is restricted to active retail products linked through the
-- canonical Active Sports supplier UUID and catalogue relationship.
begin;
set local lock_timeout='5s';

do $preflight$
begin
  if to_regprocedure('public.club_submit_price_match_request(uuid,uuid,jsonb,text,text,integer,text)') is null
    or to_regprocedure('public.club_decide_price_match_request(uuid,text,integer,boolean,text)') is null
    or to_regprocedure('public.club_begin_price_match_checkout(uuid,uuid,text)') is null
    or to_regclass('public.club_supplier_products') is null
    or to_regclass('public.club_suppliers') is null then
    raise exception 'Price-match supplier eligibility prerequisites changed; no definitions were modified';
  end if;
end;
$preflight$;

create or replace function public.club_is_active_sports_trade_price_match_product(p_organisation_id uuid,p_product_id uuid)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(
    select 1
    from public.club_commerce_products cp
    join public.club_supplier_products sp
      on sp.id::text=substring(cp.supplier_reference from '^supplier_product:([0-9a-f-]{36})$')
     and sp.organisation_id=cp.organisation_id and sp.club_product_id=cp.id
    join public.club_suppliers s on s.id=sp.supplier_id and s.organisation_id=sp.organisation_id
    where cp.organisation_id=p_organisation_id and cp.id=p_product_id and cp.active
      and cp.sell_price_minor>0 and cp.service_id is null and 'online'=any(cp.sales_channels)
      and lower(btrim(coalesce(cp.category,''))) not in ('apparel','membership','memberships','pass','passes','service','services')
      and lower(btrim(coalesce(sp.category,'')))<>'apparel'
      and lower(coalesce(cp.sku,''))<>'mh-transformation-10w-2027'
      and lower(coalesce(cp.sku,'')) !~ '(^|[-_])(pt|membership|pass)([-_]|$)'
      and s.id='4596a9bf-0ce6-49f1-897e-8f0a6d08630c'::uuid and s.active
      and sp.supplier_id='4596a9bf-0ce6-49f1-897e-8f0a6d08630c'::uuid
      and sp.active and sp.sellable and not sp.discontinued
  );
$$;
revoke all on function public.club_is_active_sports_trade_price_match_product(uuid,uuid) from public,anon,authenticated;

do $guard_price_match_rpcs$
declare
  item text;
  definition text;
  patched text;
  occurrences integer;
  guards text[] := array[
    'public.club_submit_price_match_request(uuid,uuid,jsonb,text,text,integer,text)|$needle$ if not found then raise exception ''Product is unavailable'' using errcode=''P0002''; end if;$needle$|$replace$ if not found then raise exception ''Product is unavailable'' using errcode=''P0002''; end if; if not public.club_is_active_sports_trade_price_match_product(p_organisation_id,p.id) then raise exception ''Only Active Sports retail products can be price matched'' using errcode=''22023''; end if;$replace$',
    'public.club_decide_price_match_request(uuid,text,integer,boolean,text)|$needle$ if p_decision in (''approve'',''counter'') then$needle$|$replace$ if p_decision in (''approve'',''counter'') and not public.club_is_active_sports_trade_price_match_product(r.organisation_id,r.product_id) then raise exception ''Only Active Sports retail products can be approved for price matching'' using errcode=''22023''; end if; if p_decision in (''approve'',''counter'') then$replace$',
    'public.club_begin_price_match_checkout(uuid,uuid,text)|$needle$ if not found then raise exception ''Product is not available for online purchase'' using errcode=''P0002''; end if;$needle$|$replace$ if not found then raise exception ''Product is not available for online purchase'' using errcode=''P0002''; end if; if not public.club_is_active_sports_trade_price_match_product(r.organisation_id,p.id) then raise exception ''This offer is no longer eligible for price-match checkout'' using errcode=''22023''; end if;$replace$'
  ];
begin
  foreach item in array guards loop
    declare parts text[]; signature text; needle text; replacement text; function_oid regprocedure;
    begin
      parts:=string_to_array(item,'|');
      if array_length(parts,1)<>3 then raise exception 'Invalid guarded price-match replacement'; end if;
      signature:=parts[1];
      needle:=substring(parts[2] from '^\$needle\$(.*)\$needle\$$');
      replacement:=substring(parts[3] from '^\$replace\$(.*)\$replace\$$');
      function_oid:=to_regprocedure(signature);
      if needle is null or replacement is null or function_oid is null then raise exception 'Price-match function definition cannot be safely identified: %',signature; end if;
      definition:=pg_get_functiondef(function_oid);
      occurrences:=(length(definition)-length(replace(definition,needle,'')))/length(needle);
      if occurrences<>1 then raise exception 'Price-match function changed; refusing unverified supplier eligibility patch: %',signature; end if;
      patched:=replace(definition,needle,replacement);
      execute patched;
    end;
  end loop;
end;
$guard_price_match_rpcs$;

commit;
