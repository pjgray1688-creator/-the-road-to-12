import { notFound } from "next/navigation";
import { madhousePublicJoiningEnabled } from "@/lib/madhouse-public-joining";
import "./madhouse-test-agreement.css";

export const metadata = { title: "Madhouse test agreement · Preview only" };

export default function MadhouseTestAgreementPage() {
  if (!madhousePublicJoiningEnabled() || process.env.VERCEL_ENV !== "preview") notFound();
  return <main className="mhp-agreement"><header><b>MADHOUSE GYM</b><span>ISOLATED PREVIEW · TEST CONTENT</span></header><p className="eyebrow">TEST ONLY · NOT LEGAL TERMS</p><h1>Madhouse membership agreement test page</h1><div role="note"><strong>This is test content only.</strong><p>This page exists only to validate the Preview joining and acceptance flow. It is not a membership contract and does not set prices, renewal rules, cancellation rights, refunds, access conditions or other legal terms. Do not use this page for a public launch or Production payment.</p></div><p>When the approved Madhouse membership agreement is supplied, configure its version and HTTPS URL for the isolated Preview. Production online joining remains disabled until the approved agreement has been configured there.</p></main>;
}
