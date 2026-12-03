import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("final release manifest orders and checksums the three Madhouse operational Finance migrations", () => {
  const expected = [
    "supabase/migrations/2027-03-09-stripe-dispute-import-and-commerce-classification.sql",
    "supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql",
    "supabase/migrations/2027-03-11-abe-sachet-reporting-category-correction.sql",
  ];
  const manifest = read("supabase/deployment/2026-12-03-madhouse-final-release-migrations.txt");
  for (let i = 0; i < expected.length; i++) {
    assert.ok(manifest.indexOf(expected[i]) > manifest.indexOf(expected[i - 1] ?? "2026-12-05-madhouse-collection-submission-safety.sql"));
  }
  const release = read("supabase/deployment/2026-12-03-madhouse-final-release-manifest.md");
  expected.forEach((path, index) => {
    const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
    assert.ok(release.includes(`| ${index + 17} | \`${path}\` | \`${hash}\` |`));
  });
  const isolated = read("supabase/deployment/2027-03-10-stripe-recovery-isolated-migrations.txt");
  assert.match(isolated, /2027-03-09-stripe-dispute-import-and-commerce-classification\.sql/);
  assert.match(isolated, /2027-03-10-commerce-reporting-category-history-and-stripe-recovery\.sql/);
  assert.doesNotMatch(isolated, /2027-03-11-abe-sachet-reporting-category-correction\.sql/);
});

test("ABE correction scopes only the three exact order lines and preserves financial and fulfilment evidence", () => {
  const sql = read("supabase/migrations/2027-03-11-abe-sachet-reporting-category-correction.sql");
  for (const order of ["f59c04d4-6aeb-47b1-881c-bda3bb071a90", "8417111a-0857-4c41-93c8-ddaa5eafebc6", "8f827abd-7f7f-4a70-a5e9-c0916f05a971"]) assert.ok(sql.includes(order));
  assert.match(sql, /if line_count<>3 or order_count<>3/);
  assert.match(sql, /create unique index if not exists club_commerce_reporting_category_migration_line_uq/);
  assert.match(sql, /set reporting_category='supplements'/);
  assert.doesNotMatch(sql, /set (?:total_minor|amount_minor|status|fulfilment_status|quantity|line_total_minor)\s*=/i);
  assert.match(sql, /classification only/);
});
