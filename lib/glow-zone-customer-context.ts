import type { SupabaseClient } from "@supabase/supabase-js";
import { GLOW_ZONE_ORGANISATION_ID } from "@/lib/glow-zone";
import { glowCustomerMissingFields, type GlowZoneCustomerDetails } from "@/lib/glow-zone-customer-details";
type GlowOrganisation={id:string;name:string;slug:string;active:true};type MembershipBoundaryRow={organisation?:{id?:string};membership?:{status?:string}};
const ORGANISATION_ID_PATTERN=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Preview may select its isolated Madhouse tenant; production keeps the established tenant default. */
export function glowZoneOrganisationId(){
  const configured=process.env.VERCEL_ENV==="production"?GLOW_ZONE_ORGANISATION_ID:process.env.R12_GLOW_ZONE_ORGANISATION_ID?.trim()||GLOW_ZONE_ORGANISATION_ID;
  return ORGANISATION_ID_PATTERN.test(configured)?configured:null;
}
/** Resolves an existing linked customer without creating membership, entitlement or access. */
export async function resolveGlowZoneCustomerContext(client:SupabaseClient,userId:string){
  const organisationId=glowZoneOrganisationId();
  if(!organisationId)return{state:"unavailable" as const};
  const [serviceResult,customerResult,membershipResult,profileResult,ageResult]=await Promise.all([
    client.from("club_location_service_hours").select("organisation_id").eq("organisation_id",organisationId).eq("location_name","Carlton").eq("service_key","sunbeds"),
    client.from("club_customers").select("id,organisation_id,status,first_name,last_name,email,phone").eq("organisation_id",organisationId).eq("user_id",userId),
    client.rpc("club_list_my_memberships"),
    client.from("profiles").select("first_name,last_name,email").eq("id",userId).maybeSingle(),
    client.rpc("club_glow_my_customer_account_secure",{p_organisation_id:organisationId}),
  ]);
  if(serviceResult.error||customerResult.error)return{state:"unavailable" as const};
  const organisationIds=[...new Set((serviceResult.data??[]).map(value=>String(value.organisation_id)))];
  if(organisationIds.length!==1||organisationIds[0]!==organisationId)return{state:"unavailable" as const};
  const target:GlowOrganisation={id:organisationId,name:"Madhouse Gym Carlton",slug:"madhouse-gym",active:true};
  const customer=(customerResult.data??[]).find(value=>String(value.organisation_id)===target.id);
  if(!customer)return{state:"unlinked" as const,organisation:target};
  const profile=profileResult.data;
  const details:GlowZoneCustomerDetails={firstName:String(customer.first_name??profile?.first_name??""),lastName:String(customer.last_name??profile?.last_name??""),email:String(customer.email??profile?.email??""),phone:String(customer.phone??"")};
  const membershipPricingAvailable=!membershipResult.error;
  const activeGymMembership=membershipPricingAvailable&&(Array.isArray(membershipResult.data)?membershipResult.data:[]).some(value=>{const row=value as MembershipBoundaryRow;return row.organisation?.id===target.id&&row.membership?.status==="active";});
  const ageAccount=ageResult.data&&typeof ageResult.data==="object"?ageResult.data as {age_status?:string}:{};
  return{state:"ready" as const,organisation:target,customerId:String(customer.id),activeGymMembership,membershipPricingAvailable,details,missingDetails:glowCustomerMissingFields(details),declaredUnder18:ageAccount.age_status==="under_18"};
}
