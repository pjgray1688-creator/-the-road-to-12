import { redirect } from "next/navigation";
import { AppShell, EmptyState, PageHeader, Surface } from "@/components/ui";
import { MemberDemoNotice } from "@/components/member-demo-notice";
import { MadhouseBalanceCardTopup } from "@/components/madhouse-repeat-pass-purchase";
import { serverSupabase } from "@/lib/supabase-server";
import { clubRepository } from "@/lib/club-repository";
import { hasPlayReviewerEntitlement } from "@/lib/play-reviewer";

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);

type MembershipRow = { organisation?: { id?: string; name?: string; slug?: string } };

export default async function MemberBalancePage({ searchParams }: { searchParams?: Promise<{ org?: string; topup?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?mode=signIn&next=%2Fmember-hub%2Fbalance");
  if (hasPlayReviewerEntitlement(user)) return <AppShell className="module-page member-area-page"><PageHeader eyebrow="MADHOUSE BALANCE" title="Balance management"/><MemberDemoNotice/><Surface><h2>Example balance</h2><p className="muted">Sample only. Balance top-ups and payments are disabled in review mode.</p><strong>{money(1250, "GBP")}</strong></Surface></AppShell>;

  const params = await searchParams;
  const { data, error } = await client.rpc("club_list_my_memberships");
  const rows = !error && Array.isArray(data) ? data as MembershipRow[] : [];
  const madhouse = rows.find(row => row.organisation?.slug?.toLowerCase() === "madhouse-gym" && (!params?.org || row.organisation?.id === params.org));
  const organisationId = madhouse?.organisation?.id;
  if (!organisationId) return <AppShell className="module-page member-area-page"><PageHeader eyebrow="MADHOUSE BALANCE" title="Balance management"/><Surface><EmptyState title="Madhouse membership not linked">Link your existing Madhouse account to manage your Balance.</EmptyState></Surface></AppShell>;
  const profile = await clubRepository(client).getMemberOperationalProfile(organisationId, user.id);
  const balance = profile.customer ? await clubRepository(client).getBalanceAccountForCustomer(organisationId, profile.customer.id) : undefined;
  return <AppShell className="module-page member-area-page">
    <PageHeader eyebrow="MADHOUSE GYM" title="Balance management" description={String(madhouse?.organisation?.name ?? "Madhouse Gym")}/>
    {params?.topup === "processing" ? <Surface><p role="status"><strong>Stripe is confirming your top-up.</strong> Balance credit appears only after its signed payment confirmation.</p></Surface> : params?.topup === "cancelled" ? <Surface><p role="status">Checkout wasn’t completed. No Balance credit has been added.</p></Surface> : null}
    <Surface><span className="eyebrow">AVAILABLE BALANCE</span><h2>{balance ? money(balance.balanceMinor, balance.currency) : "No Balance account linked"}</h2><p className="muted">Use Madhouse Balance at checkout or top up securely by card. Card credit appears only after Stripe confirms payment.</p></Surface>
    {profile.customer ? <MadhouseBalanceCardTopup organisationId={organisationId} customerId={profile.customer.id}/> : <Surface><p role="status" className="muted">Your Madhouse customer record is not linked yet. Ask reception to check your account before topping up.</p></Surface>}
    <a className="back-button" href={`/member-hub?org=${encodeURIComponent(organisationId)}`}>Back to Member Area</a>
  </AppShell>;
}
