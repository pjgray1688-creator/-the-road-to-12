import { NextRequest, NextResponse } from "next/server";
import { adminSupabase } from "@/lib/supabase-admin";

export const runtime = "nodejs";
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const deviceId=request.headers.get("x-r12-device-id"); const nonce=request.headers.get("x-r12-request-nonce"); const presentedAt=request.headers.get("x-r12-presented-at"); const authorization=request.headers.get("authorization");
  if(!deviceId||!nonce||!presentedAt||!authorization?.startsWith("Bearer "))return NextResponse.json({error:"Device authentication required"},{status:401,headers:noStore});
  let body:{credential?:unknown;credentialType?:unknown}; try{body=await request.json()}catch{return NextResponse.json({error:"Invalid request"},{status:400,headers:noStore})}
  if(typeof body.credential!=="string"||body.credential.length<1||body.credential.length>256||!(["pin","qr","legacy_member_reference","barcode"] as unknown[]).includes(body.credentialType??"pin"))return NextResponse.json({error:"Invalid credential"},{status:400,headers:noStore});
  if((body.credentialType??"pin")==="pin"&&!/^\d{6}$/.test(body.credential as string))return NextResponse.json({error:"Invalid access PIN"},{status:400,headers:noStore});
  const admin=adminSupabase();
  const {data,error}=await admin.rpc("club_device_access_decision",{p_device_id:deviceId,p_secret:authorization.slice(7),p_nonce:nonce,p_presented_at:presentedAt,p_credential:body.credential,p_credential_type:body.credentialType??"pin"});
  if(error){const status=error.code==="42501"?401:error.code==="23505"?409:error.code==="54000"?429:400;return NextResponse.json({error:status===429?"Too many requests":"Access request rejected"},{status,headers:noStore});}
  const decision=data as { allowed?:boolean; unlockPermitted?:boolean; membership?:{id?:string;startsAt?:string|null;endsAt?:string|null} } | null;
  if(decision?.allowed===true&&decision.unlockPermitted===true&&decision.membership?.id){
    const {data:membership,error:membershipError}=await admin.from("club_memberships").select("product_id").eq("id",decision.membership.id).maybeSingle();
    if(!membershipError&&membership?.product_id){
      const {data:rule,error:ruleError}=await admin.from("club_membership_product_rules").select("access_timezone,access_weekdays,access_opens_at,access_closes_at").eq("product_id",membership.product_id).maybeSingle();
      if(!ruleError)return NextResponse.json({...decision,offlineAuthorization:{validFrom:decision.membership.startsAt,validUntil:decision.membership.endsAt,timezone:rule?.access_timezone??null,weekdays:rule?.access_weekdays??null,opensAt:rule?.access_opens_at??null,closesAt:rule?.access_closes_at??null}},{headers:noStore});
    }
  }
  return NextResponse.json(data,{headers:noStore});
}
