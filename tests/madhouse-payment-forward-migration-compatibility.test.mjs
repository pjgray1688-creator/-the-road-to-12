import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql', import.meta.url), 'utf8');
const route = "case when v_checkout='monthly_recurring' and v_slug='madhouse-gym' then 'stripe' when v_checkout='monthly_recurring' then 'gocardless' end";

function runRouteAndTimestampEdits(definition) {
  return definition
    .replaceAll("case when v_checkout='monthly_recurring' then 'stripe' end", route)
    .replaceAll("case when v_checkout='monthly_recurring' then case when v_slug='madhouse-gym' then 'stripe' else 'gocardless' end end", route)
    .replaceAll('location_id=p_location_id,status=v_status', 'location_id=p_location_id,terms_accepted_at=coalesce(terms_accepted_at,now()),status=v_status')
    .replaceAll('location_id,status,idempotency_key', 'location_id,terms_accepted_at,status,idempotency_key')
    .replaceAll('v_product.id,p_location_id,v_status', 'v_product.id,p_location_id,now(),v_status');
}

test('accepts the exact corrected Production GoCardless expression and is idempotent', () => {
  const productionDefinition = `update public.club_membership_join_requests set recurring_provider=${route};\ninsert into public.club_membership_join_requests(...,recurring_provider) values(...,${route});\nupdate public.club_membership_join_requests set location_id=p_location_id,terms_accepted_at=coalesce(terms_accepted_at,now()),status=v_status;`;
  const result = runRouteAndTimestampEdits(productionDefinition);
  assert.equal(result, productionDefinition);
  assert.equal((result.match(/when v_checkout='monthly_recurring' then 'gocardless' end/g) || []).length, 2);
});

test('corrects the original March 24 INSERT and UPDATE assignments and initializes request acceptance', () => {
  const original = `update public.club_membership_join_requests set location_id=p_location_id,status=v_status,recurring_provider=case when v_checkout='monthly_recurring' then 'stripe' end;\ninsert into public.club_membership_join_requests(organisation_id,user_id,customer_id,product_id,location_id,status,idempotency_key,recurring_provider) values(p_organisation_id,v_user,v_customer.id,v_product.id,p_location_id,v_status,btrim(p_idempotency_key),case when v_checkout='monthly_recurring' then 'stripe' end);`;
  const result = runRouteAndTimestampEdits(original);
  assert.match(result, /location_id=p_location_id,terms_accepted_at=coalesce\(terms_accepted_at,now\(\)\),status=v_status/);
  assert.match(result, /location_id,terms_accepted_at,status,idempotency_key/);
  assert.match(result, /p_location_id,now\(\),v_status/);
  assert.equal((result.match(/when v_checkout='monthly_recurring' then 'gocardless' end/g) || []).length, 2);
});

test('does not install a table trigger and retains the targeted saved-attempt RPC guard', () => {
  assert.doesNotMatch(sql, /create\s+trigger/i);
  assert.match(sql, /joining fee changed after stripe checkout began/i);
  assert.ok(sql.includes("stripe_checkout_generation[[:space:]]*>[[:space:]]*0"));
});
