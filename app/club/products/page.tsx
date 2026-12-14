import { redirect } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { AppShell, BackButton, EmptyState, PageHeader } from "@/components/ui";
import { ClubSectionNav } from "@/components/club-shell";
import { ClubCatalogue } from "@/components/club-catalogue";
import { ClubSupplierPricing } from "@/components/club-supplier-pricing";
import type { SupplierPricingOffer } from "@/lib/club-supplier-catalogue";
import { ClubProductsPricing } from "@/components/club-products-pricing";
import { resolveClubOrganisationContext } from "@/lib/club-server-context";
import { resolveMadhouseSystemAdministratorContext } from "@/lib/club-system-administration";
import { serverSupabase } from "@/lib/supabase-server";
import { isLegacyDemoCommerceProduct, sortCommerceProductsForOperations } from "@/lib/club-commerce";

export default async function ClubProductsPage({ searchParams }: { searchParams?: Promise<{ org?: string }> }) {
  const client = await serverSupabase();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/account?app=club&mode=signIn");
  const context = await resolveClubOrganisationContext(client, user.id, (await searchParams)?.org);
  const systemAdmin = context?.organisation.slug === "madhouse-gym" ? await resolveMadhouseSystemAdministratorContext(client, user, context.organisation.id) : undefined;
  if (!context || (context.organisation.slug === "madhouse-gym" ? !systemAdmin : !(await context.repository.hasCapability(context.organisation.id, user.id, "commerce.pricing_manage")))) {
    return <AppShell className="module-page club-page"><PageHeader title={context?.organisation.slug === "madhouse-gym" ? "System Administration" : "Products & Pricing"} /><EmptyState title={context?.organisation.slug === "madhouse-gym" ? "Access restricted" : "Management access required"}>Supplier pricing and catalogue controls are limited to authorised administrators.</EmptyState><AppNav /></AppShell>;
  }
  const canManageSupplier = await context.repository.hasCapability(context.organisation.id, user.id, "supplier.catalogue_manage");
  const [products, pricing] = await Promise.all([context.repository.listCommerceProducts(context.organisation.id), canManageSupplier ? client.rpc("club_list_supplier_pricing", { p_organisation_id: context.organisation.id }) : Promise.resolve({ data: [], error: null })]);
  const commerceById = new Map(products.map(product => [product.id, product.sellPriceMinor]));
  const offers = (Array.isArray(pricing.data) ? pricing.data as SupplierPricingOffer[] : []).map(offer => offer.club_product_id && commerceById.has(offer.club_product_id) ? { ...offer, retail_price_minor: commerceById.get(offer.club_product_id)! } : offer);
  const localProducts = sortCommerceProductsForOperations(products.filter(product => product.active && !isLegacyDemoCommerceProduct(product)));
  const query = `?org=${encodeURIComponent(context.organisation.id)}`;
  return <AppShell className="module-page club-page club-products-pricing-page"><PageHeader title="Products & Pricing" /><ClubSectionNav organisation={context.organisation} role={context.role} contexts={context.availableContexts} systemAdministrator={Boolean(systemAdmin)} /><ClubProductsPricing products={localProducts} />{canManageSupplier ? pricing.error ? <EmptyState title="Supplier pricing is unavailable">Ask an administrator to check catalogue setup before importing.</EmptyState> : <ClubSupplierPricing organisationId={context.organisation.id} offers={offers} /> : null}<ClubCatalogue organisationId={context.organisation.id} products={localProducts} /><BackButton href={`/club/shop${query}&view=sell`}>Back to Shop</BackButton><AppNav /></AppShell>;
}
