"use server";

import { revalidatePath } from "next/cache";
import { resolveClubOperationalContext } from "@/lib/club-server-context";
import { serverSupabase } from "@/lib/supabase-server";
import { parseMinorUnits } from "@/lib/club-money";
import { validFixedTerm } from "@/lib/club-fixed-term";
import type { FixedTermUnit } from "@/lib/club";

export async function saveMembershipPromotionAction(input: {
  organisationId: string; productId: string; firstPeriod: string; startsAt: string; endsAt: string; goodieBagUntil: string; active: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to configure membership terms." };
    const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
    if (!context || context.organisation.slug !== "madhouse-gym" || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage")) || !["owner", "gym_admin"].includes(context.role)) {
      return { ok: false, error: "Only authorised Madhouse membership managers can configure this offer." };
    }
    const firstPeriodMinor = parseMinorUnits(input.firstPeriod);
    const iso = (value: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00Z` : "";
    const startsAt = iso(input.startsAt); const endsAt = iso(input.endsAt); const goodieBagUntil = iso(input.goodieBagUntil);
    if (!/^[0-9a-f-]{36}$/i.test(input.productId) || firstPeriodMinor === undefined || firstPeriodMinor <= 0
      || !startsAt || !endsAt || !goodieBagUntil || Date.parse(startsAt) >= Date.parse(endsAt) || Date.parse(goodieBagUntil) > Date.parse(endsAt)) {
      return { ok: false, error: "Enter valid first-month, start, end and goodie bag dates." };
    }
    const { error } = await client.rpc("club_save_membership_promotion", {
      p_organisation_id: context.organisation.id, p_product_id: input.productId, p_first_period_minor: firstPeriodMinor,
      p_starts_at: startsAt, p_ends_at: endsAt, p_goodie_bag_until: goodieBagUntil, p_active: input.active,
    });
    if (error) return { ok: false, error: error.code === "42501" ? "The database did not authorise this offer change." : "This offer could not be saved." };
    revalidatePath("/club/memberships", "page"); revalidatePath("/join/madhouse-gym", "page");
    return { ok: true };
  } catch { return { ok: false, error: "This offer could not be saved." }; }
}

export async function saveFixedTermMembershipProductAction(input: {
  organisationId: string; productId?: string; name: string; price: string;
  durationValue: number; durationUnit: FixedTermUnit; sellable: boolean; joiningFee: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const client = await serverSupabase();
    const { data: { user } } = await client.auth.getUser();
    if (!user) return { ok: false, error: "Sign in to configure membership products." };
    const context = await resolveClubOperationalContext(client, user.id, input.organisationId);
    if (!context || !(await context.repository.hasCapability(context.organisation.id, user.id, "memberships.manage")) || !["owner", "gym_admin"].includes(context.role)) {
      return { ok: false, error: "Only authorised Club management can configure fixed-term products." };
    }
    const name = input.name.trim();
    const priceMinor = parseMinorUnits(input.price);
    const joiningFeeMinor = input.joiningFee.trim() === "" ? null : parseMinorUnits(input.joiningFee);
    if (!name || name.length > 120 || priceMinor === undefined || (joiningFeeMinor === undefined) || !validFixedTerm(input.durationValue, input.durationUnit)) {
      return { ok: false, error: "Enter a valid product name, GBP price, joining fee and duration." };
    }
    const { error } = await client.rpc("club_save_fixed_term_membership_product", {
      p_organisation_id: context.organisation.id, p_product_id: input.productId ?? null,
      p_name: name, p_price_minor: priceMinor, p_duration_value: input.durationValue,
      p_duration_unit: input.durationUnit, p_sellable: input.sellable, p_joining_fee_minor: joiningFeeMinor,
    });
    if (error) return { ok: false, error: error.code === "42501" ? "The database did not authorise this product change." : "The fixed-term product could not be saved." };
    revalidatePath("/club/memberships", "page");
    revalidatePath("/club/join", "page");
    return { ok: true };
  } catch {
    return { ok: false, error: "The fixed-term product could not be saved." };
  }
}
