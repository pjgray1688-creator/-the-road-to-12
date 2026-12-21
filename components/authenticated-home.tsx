"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { BrandLockup } from "@/components/brand-lockup";
import { browserSupabase } from "@/lib/supabase-browser";
import { HomeShell } from "./home-shell";
import { setStorageUserId } from "@/lib/storage";
import { authHomeStateForUser, type AuthHomeState } from "@/lib/auth-home-state";
import { SocialAuthButtons } from "@/components/social-auth-buttons";

export function AuthenticatedHome() {
  const [state, setState] = useState<AuthHomeState>("loading"); const [userId, setUserId] = useState<string | null>(null);
  useEffect(() => {
    const supabase = browserSupabase();
    let alive = true;
    let settled = false;
    let timeout: number | undefined;
    const finish = (id: string | null) => {
      if (!alive) return;
      settled = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
      setStorageUserId(id); setUserId(id); setState(authHomeStateForUser(id));
    };
    timeout = window.setTimeout(() => { if (alive && !settled) setState("error"); }, 12_000);
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      // Do not mistake an unauthenticated initial read (which can precede a
      // cookie-backed session restoration) for an explicit sign-out.
      if (event === "INITIAL_SESSION" && !session) return;
      finish(session?.user.id ?? null);
    });
    void supabase.auth.getSession().then(({ data, error }) => {
      if (settled) return;
      if (error) { settled = true; if (timeout !== undefined) window.clearTimeout(timeout); setState("error"); return; }
      finish(data.session?.user.id ?? null);
    }).catch(() => {
      if (alive && !settled) { settled = true; if (timeout !== undefined) window.clearTimeout(timeout); setState("error"); }
    });
    return () => { alive = false; if (timeout !== undefined) window.clearTimeout(timeout); listener.subscription.unsubscribe(); };
  }, []);
  if (state === "loading") return <main className="shell auth-splash" aria-busy="true"><BrandLockup /><span className="loading-indicator" aria-label="Loading" /></main>;
  if (state === "signed_out") return <main className="shell auth-welcome"><BrandLockup /><h1>Your training.<br />Your <em>recovery.</em></h1><p>One intelligent system to train, recover and track progress — built around you.</p><div className="welcome-glimpse" aria-label="App capabilities"><span>Adaptive training</span><span>Readiness</span><span>Progress</span></div><SocialAuthButtons app="training" next="/onboarding" /><div className="auth-welcome-actions"><Link className="primary big" href="/account?mode=signUp">Create account with email <span>→</span></Link><Link className="secondary big" href="/account?mode=signIn">Existing account sign-in</Link></div><p className="landing-note">Private by design · built for the long run</p></main>;
  if (state === "signed_in" && userId) return <HomeShell key={userId} userId={userId} />;
  return <main className="shell auth-welcome"><BrandLockup /><h1>We couldn&apos;t restore your session.</h1><p>Try again, or open your account to sign in.</p><button className="primary" onClick={() => window.location.reload()}>Try again</button><Link className="secondary" href="/account?mode=signIn">Open account</Link></main>;
}
