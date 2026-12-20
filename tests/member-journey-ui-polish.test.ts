import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("shared page titles never render decorative eyebrow labels", () => {
  const ui = read("components/ui.tsx");
  const pageHeader = ui.slice(ui.indexOf("export function PageHeader"), ui.indexOf("export function BackButton"));
  assert.match(pageHeader, /export function PageHeader\(\{ eyebrow, title, description, children \}/);
  assert.doesNotMatch(pageHeader, /<p className="eyebrow">\{eyebrow\}/);
  assert.match(pageHeader, /pageHeaderStatus\(eyebrow\)/);
  assert.match(pageHeader, /page-header-status/);
  assert.match(ui, /Restricted read-only access/);
  assert.match(ui, /Authorised admin only/);
  for (const file of ["app/training/page.tsx", "app/progress/page.tsx", "app/club/page.tsx", "app/member-hub/activate/page.tsx", "app/member-hub/glow-zone/page.tsx"]) {
    assert.match(read(file), /<PageHeader/);
  }
  assert.doesNotMatch(read("components/training-setup-choice.tsx"), /TRAINING SETUP<\/p>/);
  assert.doesNotMatch(read("components/authenticated-home.tsx"), /landing-kicker/);
  assert.doesNotMatch(read("app/onboarding/create/page.tsx"), /YOUR STARTING PROGRAMME/);
});

test("gym directory presents individual real catalogue cards and hides joining consistently with its gate", () => {
  const page = read("app/join/page.tsx");
  const styles = read("app/join/join-directory.module.css");
  assert.match(page, /club_list_joinable_organisations/);
  assert.match(page, /club_list_join_locations/);
  assert.match(page, /organisation\.branding/);
  assert.match(page, /<article className=\{styles\.card\}/);
  assert.match(page, /locations\.map\(location/);
  assert.match(page, /madhousePublicJoiningEnabled\(\)/);
  assert.match(page, /Online joining is currently unavailable/);
  assert.match(page, /I already have a membership/);
  assert.match(page, /!user \? [\s\S]*Sign in to continue/);
  assert.match(styles, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(styles, /@media \(max-width: 680px\)/);
});

test("gated Madhouse destination gives a branded availability page, while enabled journey keeps existing actions", () => {
  const page = read("app/join/[clubSlug]/page.tsx");
  const availability = page.indexOf('if (slug === "madhouse-gym" && !madhousePublicJoiningEnabled()) return <AppShell');
  const dataRead = page.indexOf("const supabase = await serverSupabase()");
  assert.ok(availability > 0 && availability < dataRead);
  assert.match(page, /Image className=\{styles\.availabilityLogo\}/);
  assert.match(page, /Online joining is currently unavailable/);
  assert.match(page, /Link my existing membership/);
  assert.match(page, /madhousePublicJoiningEnabled\(\)/);
  assert.match(page, /<MadhousePublicJoin/);
});

test("unlinked Member Area is a polished joining and membership-linking destination", () => {
  const hub = read("components/member-hub.tsx");
  const css = read("components/member-hub-unlinked.module.css");
  assert.match(hub, /Connect your gym membership/);
  assert.match(hub, /Connect your gym membership/);
  assert.match(hub, /href="\/member-hub\/link"/);
  assert.match(hub, /href="\/join"/);
  assert.match(css, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 560px\)/);
});

test("post-verification destinations remain distinct for training, Madhouse activation and new joining", () => {
  const destinations = read("lib/auth-app.ts");
  const activation = read("components/member-activation-claim.tsx");
  const joining = read("app/api/public/madhouse/join/otp/route.ts");
  assert.match(destinations, /registrationReturnTo: "\/onboarding"/);
  assert.match(activation, /window\.location\.pathname\}\$\{window\.location\.search\}#token=/);
  assert.match(activation, /mode=signUp&next=\$\{encodeURIComponent\(returnTo\)\}/);
  assert.match(joining, /auth_return_to: "\/join\/madhouse-gym"/);
  assert.match(read("components/training-setup-choice.tsx"), /router\.push\("\/member-hub"\)/);
});
