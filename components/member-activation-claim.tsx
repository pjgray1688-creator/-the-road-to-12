"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { browserSupabase } from "@/lib/supabase-browser";
import { validateMadhouseMemberInvitationAction, redeemMadhouseMemberInvitationAction } from "@/app/club/members/activation/actions";
import { captureMemberInvitationToken } from "@/lib/member-invitation-browser-token";
import styles from "./member-activation-claim.module.css";

const TOKEN = /^[a-f0-9]{64}$/i;
type State = "loading" | "invalid" | "ready" | "linking" | "linked" | "staff_review" | "account_mismatch" | "link_error";

export function MemberActivationClaim({ invitationId, userEmail, emailVerified }: { invitationId: string; userEmail?: string; emailVerified: boolean }) {
  const [token, setToken] = useState("");
  const [state, setState] = useState<State>("loading");
  const [maskedEmail, setMaskedEmail] = useState("");
  const [message, setMessage] = useState("");
  const linking = useRef(false);

  useEffect(() => {
    const presented = captureMemberInvitationToken(
      invitationId,
      window.location.hash,
      key => window.sessionStorage.getItem(key),
      (key, value) => window.sessionStorage.setItem(key, value),
    );
    try {
      if (window.location.hash) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch { /* Keep the captured bearer in memory if URL cleanup is unavailable. */ }
    let active = true;
    if (!TOKEN.test(presented)) {
      const timer = window.setTimeout(() => { if (active) setState("invalid"); }, 0);
      return () => { active = false; window.clearTimeout(timer); };
    }
    void validateMadhouseMemberInvitationAction({ invitationId, token: presented }).then(result => {
      if (!active) return;
      if (!result.ok) { setState("invalid"); return; }
      setToken(presented);
      setMaskedEmail(result.maskedEmail);
      setState("ready");
    }).catch(() => { if (active) setState("invalid"); });
    return () => { active = false; };
  }, [invitationId]);

  const returnTo = useMemo(() => {
    if (!token || typeof window === "undefined") return "";
    return `${window.location.pathname}${window.location.search}#token=${token}`;
  }, [token]);
  const signInHref = returnTo ? `/account?mode=signIn&next=${encodeURIComponent(returnTo)}` : "#";
  const signUpHref = returnTo ? `/account?mode=signUp&next=${encodeURIComponent(returnTo)}` : "#";
  const verifiedClaimNext = encodeURIComponent("/member-hub/link");
  const verifiedSignInHref = `/account?mode=signIn&next=${verifiedClaimNext}`;
  const verifiedSignUpHref = `/account?mode=signUp&next=${verifiedClaimNext}`;

  useEffect(() => {
    if (state !== "ready" || !userEmail || !emailVerified || !token || linking.current) return;
    linking.current = true;
    setState("linking");
    void redeemMadhouseMemberInvitationAction({ invitationId, token }).then(result => {
      if (result.ok) {
        try { window.sessionStorage.removeItem(`r12-member-activation:${invitationId}`); } catch {}
        setState("linked");
      } else if (result.state === "staff_verification_required") setState("staff_review");
      else if (result.state === "account_mismatch") setState("account_mismatch");
      else { setMessage("We couldn’t complete the link. Check you’re signed in with the email on the invitation, then try again."); setState("link_error"); linking.current = false; }
    }).catch(() => { setMessage("We couldn’t complete the link. Please try again."); setState("link_error"); linking.current = false; });
  }, [emailVerified, invitationId, maskedEmail, state, token, userEmail]);

  async function signOutAndRetry() {
    await browserSupabase().auth.signOut({ scope: "local" });
    window.location.reload();
  }

  if (state === "loading") return <div className={styles.panel} aria-busy="true"><p role="status">Checking your secure invitation…</p></div>;
  if (state === "invalid") return <section className={styles.panel} aria-labelledby="activation-recovery-title">
    <h2 id="activation-recovery-title">This invitation link can’t be verified</h2>
    <p>The email link may have lost its secure token. You can still link your existing membership by signing in or creating an account with the exact email held by Madhouse and verifying that email address.</p>
    <div className={styles.options}>
      <Link className={styles.option} href={verifiedSignInHref}>
        <span><strong>Sign in to R12</strong><small>We’ll check your verified email against your existing Madhouse record.</small></span><b aria-hidden="true">›</b>
      </Link>
      <Link className={styles.option} href={verifiedSignUpHref}>
        <span><strong>Create an R12 account</strong><small>Confirm your email, then we’ll check for your existing membership.</small></span><b aria-hidden="true">›</b>
      </Link>
    </div>
    <p className={styles.note}>The invitation ID alone does not identify you. No membership is linked until your account email is verified and matches an unambiguous member record.</p>
  </section>;
  if (state === "linked") return <div className={styles.panel} role="status"><h2>Your membership is connected</h2><p>Your existing membership and its payment arrangements have been retained.</p><Link className={styles.primary} href="/member-hub">Open R12 Member</Link></div>;
  if (state === "staff_review") return <div className={styles.panel} role="alert"><h2>Madhouse staff need to verify your details</h2><p>Your membership has not been changed. Contact the Madhouse team to resolve the identity match.</p></div>;
  if (state === "account_mismatch") return <div className={styles.panel} role="alert"><h2>Sign in with the invited email address</h2><p>This invitation is for {maskedEmail}. Your currently signed-in account uses a different email.</p><button className={styles.secondary} type="button" onClick={() => void signOutAndRetry()}>Sign out and choose another account</button></div>;
  if (state === "linking") return <div className={styles.panel} aria-busy="true"><p role="status">Connecting your existing membership…</p></div>;
  if (state === "link_error") return <div className={styles.panel} role="alert"><h2>We couldn’t connect your membership yet</h2><p>{message}</p><button className={styles.primary} type="button" onClick={() => setState("ready")}>Try again</button></div>;

  if (userEmail && !emailVerified) return <div className={styles.panel}><h2>Verify your R12 account</h2><p>Finish verifying the account registered with {userEmail}, then return here. The invitation remains in this browser.</p><Link className={styles.primary} href={`/account/verify?app=training&next=${encodeURIComponent(returnTo)}`}>Continue email verification</Link></div>;
  if (userEmail) return <div className={styles.panel} aria-busy="true"><p role="status">Checking the signed-in account against your invitation…</p></div>;

  return <section className={styles.panel} aria-labelledby="activation-options-title">
    <h2 id="activation-options-title">Choose how to continue</h2>
    <p>Invitation for {maskedEmail}. Your verified R12 email must match this address before your existing membership can be connected.</p>
    {message ? <p className={styles.message} role="status">{message}</p> : null}
    <div className={styles.options}>
      <Link aria-disabled={!token} className={styles.option} href={signInHref}>
        <span><strong>Already have an R12 account?</strong><small>Sign in with the email address on this invitation.</small></span><b aria-hidden="true">›</b>
      </Link>
      <Link aria-disabled={!token} className={styles.option} href={signUpHref}>
        <span><strong>New to R12?</strong><small>Create your account, verify your email, and we’ll return you here.</small></span><b aria-hidden="true">›</b>
      </Link>
    </div>
    <p className={styles.note}>This connects your existing membership. It does not create another membership, request payment, or change who collects your fees.</p>
  </section>;
}
