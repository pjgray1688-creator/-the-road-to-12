import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { goldenTicketSavingMinor } from "../lib/club-member-basket";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Golden Ticket basket presentation shows only the authoritative applied voucher", () => {
  assert.equal(goldenTicketSavingMinor([
    { effect_type: "golden_ticket", saving_minor: 540 },
    { effect_type: "percentage_discount", saving_minor: 300 },
    { effect_type: "golden_ticket", applied_saving_minor: 100 },
  ]), 640);
  assert.equal(goldenTicketSavingMinor([{ effect_type: "golden_ticket", saving_minor: -10 }, null]), 0);
  const shop = read("../components/club-shop.tsx");
  assert.match(shop, /Golden Ticket · 20% monthly voucher/);
  assert.match(shop, /One eligible transaction per calendar month; eligibility is checked at checkout./);
});

test("Golden Ticket promotion remains entitlement-gated, once monthly, and exclusive", () => {
  const migration = read("../supabase/migrations/2026-10-01-club-promotions-engine.sql");
  assert.match(migration, /eg\.entitlement_key=pr\.eligibility->>'entitlement_key'/);
  assert.match(migration, /candidate_save:=floor\(candidate_base\*2000\/10000\)/);
  assert.match(migration, /not exists\(select 1 from public\.club_golden_ticket_redemptions r[^;]*r\.calendar_month=month_start/s);
  assert.match(migration, /if coalesce\(pr\.eligibility->>'stacking','exclusive'\)<>'combinable' then exit/);
  assert.match(migration, /unique \(organisation_id, promotion_id, user_id, calendar_month\)/);
});

test("operations dashboard exposes only capability-authorised, tenant-scoped queue data", () => {
  const migration = read("../supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql");
  assert.match(migration, /to_regprocedure\('public\.club_capability_allowed\(uuid,uuid,text\)'\)/);
  assert.match(migration, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'members\.view'\)/);
  assert.match(migration, /o\.next_due_at>=now\(\)-interval '7 days' and o\.next_due_at<=now\(\)/);
  assert.match(migration, /club_location_authorized\(p_organisation_id,permitted_location\.id\)/);
  assert.match(migration, /Madhouse operations, venue permission, or credential schema prerequisites are missing/);
  assert.match(migration, /can_finance:=public\.club_capability_allowed\(p_organisation_id,auth\.uid\(\),'payments\.take'\)/);
  assert.match(migration, /where o\.organisation_id=p_organisation_id/);
  assert.match(migration, /payment_method_family='recurring_card' and a\.provider_authority_state='expired'/);
  assert.match(migration, /payment_method_family='direct_debit'[\s\S]*provider_authority_state in \('cancelled','expired','failed','replaced'\)/);
  assert.match(migration, /revoke all on function public\.club_get_madhouse_operations_dashboard\(uuid\) from public,anon/);
  assert.match(migration, /grant execute on function public\.club_get_madhouse_operations_dashboard\(uuid\) to authenticated/);
  const overview = read("../app/club/page.tsx");
  for (const label of ["Open payment arrears", "New members · last 7 days", "Outstanding orders", "Sales price checks"]) assert.ok(overview.includes(label), `missing overview queue: ${label}`);
  for (const removed of ["Confirmed arrears in the last seven days", "Unresolved failed membership payments", "Expired recurring cards", "Direct Debit mandates needing attention", "Recently expired recurring memberships without current coverage", "Recently expired day and week passes", "Newly registered members", "Current members without an R12 account"]) assert.ok(!overview.includes(removed), `obsolete overview queue remains: ${removed}`);
  assert.match(overview, /club\/operational-alerts\?org=/);
  assert.match(overview, /club_management_list_orders_secure/);
  assert.match(overview, /isActionableOrder/);
  assert.match(read("../app/club/members/page.tsx"), /new Set\(\["all", "active", "grace", "lapsed", "access_suspended"/);
});

test("staff credential viewing decrypts existing codes only and audits without storing secrets", () => {
  const migration = read("../supabase/migrations/2026-12-20-madhouse-club-operations-dashboard-and-credential-view.sql");
  const reveal = migration.slice(migration.indexOf("create or replace function public.club_reveal_existing_member_access_credentials"));
  assert.match(reveal, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'members\.view'\)/);
  assert.match(reveal, /club_capability_allowed\(p_organisation_id,auth\.uid\(\),'members\.link_account'\)/);
  assert.doesNotMatch(reveal, /club_ensure_person_access_credentials/);
  assert.match(reveal, /insert into public\.club_audit_events[\s\S]*'access\.credentials_viewed'/);
  assert.match(reveal, /'pin_available',pin_id is not null,'qr_available',qr_id is not null/);
  assert.doesNotMatch(reveal, /metadata\).*pin_value|metadata\).*qr_value/);
});

test("Finance removes redundant filters and basis controls while retaining searchable transaction records", () => {
  const history = read("../components/club-finance-activity-history.tsx");
  const payments = read("../app/club/payments/page.tsx");
  assert.match(history, /Find a transaction/);
  assert.doesNotMatch(history, /<label>Source<select/);
  assert.doesNotMatch(history, /<label>Status<select/);
  assert.doesNotMatch(payments, /Basis and limitations|Valuation basis/);
  assert.match(payments, /ClubFinanceActivityHistory/);
});

