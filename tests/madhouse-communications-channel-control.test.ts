import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("communications makes in-app delivery primary and email an explicit opt-in", () => {
  const component = read("components/club-member-broadcast.tsx");
  const actions = read("app/club/members/messages/actions.ts");
  const migration = read("supabase/migrations/2027-04-55-madhouse-communications-channel-control.sql");
  assert.match(component, /useState\(""\);\s*const \[body, setBody\] = useState\(""\)/);
  assert.match(component, /<option value="">No link<\/option>/);
  assert.match(component, /useState\(false\);\s*const \[title/);
  assert.match(component, /Also send by email/);
  assert.match(component, /linkedRecipients\.filter/);
  assert.match(component, /Search linked members/);
  assert.match(component, /Confirm recipients/);
  assert.match(actions, /p_include_email: input\.includeEmail/);
  assert.match(actions, /p_app_path: input\.appPath \?\? null, p_send_email: input\.includeEmail/);
  assert.match(migration, /in_app_visible\s*\)/);
  assert.match(migration, /p_app_path is not null and/);
  assert.match(migration, /in_app_available/);
  assert.match(migration, /email_enabled/);
  assert.match(migration, /p_include_email or r\.user_id is not null/);
});

test("Communications is not highlighted as Members", () => {
  const shell = read("components/club-desktop-shell.tsx");
  assert.match(shell, /!path\.startsWith\("\/club\/members\/messages"\)/);
});
