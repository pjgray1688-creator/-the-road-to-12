import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { latestMadhouseJoinScreeningEvidence } from "../lib/madhouse-join-checkout-evidence";

type Screening = {
  id: string;
  organisation_id: string;
  join_request_id: string;
  user_id: string;
  screening_version_id: string;
  declaration_version_id: string;
  completed_at: string | null;
  created_at: string;
};

test("checkout verification accepts repeated completed submissions and deterministically selects the latest exact match", async () => {
  const records: Screening[] = [
    {
      id: "10000000-0000-4000-8000-000000000001",
      organisation_id: "org-current",
      join_request_id: "request-current",
      user_id: "user-current",
      screening_version_id: "screen-current",
      declaration_version_id: "declaration-current",
      completed_at: "2027-01-01T19:00:00.000Z",
      created_at: "2027-01-01T19:00:00.000Z",
    },
    {
      id: "10000000-0000-4000-8000-000000000002",
      organisation_id: "org-current",
      join_request_id: "request-current",
      user_id: "user-current",
      screening_version_id: "screen-current",
      declaration_version_id: "declaration-current",
      completed_at: "2027-01-01T20:06:00.000Z",
      created_at: "2027-01-01T20:06:00.000Z",
    },
    {
      id: "10000000-0000-4000-8000-000000000003",
      organisation_id: "org-current",
      join_request_id: "request-current",
      user_id: "user-current",
      screening_version_id: "screen-current",
      declaration_version_id: "old-declaration",
      completed_at: "2027-01-01T20:07:00.000Z",
      created_at: "2027-01-01T20:07:00.000Z",
    },
  ];
  const filters: Array<[string, string, string?]> = [];
  const order: Array<[string, boolean]> = [];
  let requestedLimit: number | undefined;
  const builder = {
    select: () => builder,
    eq: (column: string, value: string) => { filters.push(["eq", column, value]); return builder; },
    not: (column: string, operator: string, value: string) => { filters.push(["not", column, `${operator}:${value}`]); return builder; },
    order: (column: string, options: { ascending: boolean }) => { order.push([column, options.ascending]); return builder; },
    limit: (value: number) => { requestedLimit = value; return builder; },
    maybeSingle: async () => {
      const matching = records.filter(record => filters.every(([kind, column, value]) => {
        if (kind === "not") return record[column as keyof Screening] !== null;
        return String(record[column as keyof Screening]) === value;
      })).sort((a, b) => {
        for (const [column, ascending] of order) {
          const left = String(a[column as keyof Screening]);
          const right = String(b[column as keyof Screening]);
          const comparison = right.localeCompare(left);
          if (comparison !== 0) return ascending ? -comparison : comparison;
        }
        return 0;
      });
      if (requestedLimit === undefined && matching.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: matching[0] ?? null, error: null };
    },
  };
  const admin = { from: () => builder } as unknown as SupabaseClient;

  const result = await latestMadhouseJoinScreeningEvidence(admin, {
    organisationId: "org-current",
    joinRequestId: "request-current",
    userId: "user-current",
    screeningVersionId: "screen-current",
    declarationVersionId: "declaration-current",
  });

  assert.equal(result.error, null);
  assert.equal(result.data?.id, "10000000-0000-4000-8000-000000000002");
  assert.equal(requestedLimit, 1);
  assert.deepEqual(order, [["completed_at", false], ["created_at", false], ["id", false]]);
  assert.deepEqual(filters, [
    ["eq", "organisation_id", "org-current"],
    ["eq", "join_request_id", "request-current"],
    ["eq", "user_id", "user-current"],
    ["eq", "screening_version_id", "screen-current"],
    ["eq", "declaration_version_id", "declaration-current"],
    ["not", "completed_at", "is:null"],
  ]);

  const action = await readFile(new URL("../app/club/join/actions.ts", import.meta.url), "utf8");
  assert.match(action, /latestMadhouseJoinScreeningEvidence\(admin,\s*\{/);
  assert.match(action, /screeningVersionId: currentScreening\.id/);
  assert.match(action, /declarationVersionId: currentScreening\.declarationId/);
});
