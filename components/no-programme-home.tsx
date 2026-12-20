"use client";

import { useEffect, useState } from "react";
import { coachGreeting } from "@/lib/greeting";
import { HomeMemberAreaCard } from "@/components/dashboard-foundation";

type Organisation = { id: string; name: string; slug?: string };

export function NoProgrammeHome() {
  const [name, setName] = useState<string>();
  const [organisations, setOrganisations] = useState<Organisation[]>([]);
  useEffect(() => {
    void fetch("/api/account").then(response => response.ok ? response.json() : undefined).then(value => setName(value?.profile?.first_name)).catch(() => undefined);
    void fetch("/api/member-hub").then(response => response.ok ? response.json() : undefined).then(value => setOrganisations(Array.isArray(value?.organisations) ? value.organisations : [])).catch(() => undefined);
  }, []);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London";
  return <>
    <section className="today-greeting" aria-label="Today"><h1>{coachGreeting(name, timezone)}</h1></section>
    {organisations.length > 0 ? <section className="card dashboard member-gym-shortcut home-member-area" aria-label="Connected gym Member Area">{organisations.map(org => <HomeMemberAreaCard organisation={org} key={org.id}/>)}</section> : null}
    <section className="card dashboard no-programme-card"><h2>Your training starts when you&apos;re ready.</h2><p>Create a programme whenever you want to begin. Your account and gym membership remain available without one.</p><a className="primary big" href="/onboarding">Create programme <span>→</span></a></section>
  </>;
}
