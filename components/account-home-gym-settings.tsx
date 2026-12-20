"use client";

import { useEffect, useState } from "react";
import { MemberHomeGymForm } from "@/components/member-home-gym-form";

type Settings = { organisationId: string; currentLocationId?: string; locations: Array<{ id: string; name: string }> };

export function AccountHomeGymSettings() {
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => {
    void fetch("/api/member-hub?includeHomeGym=1").then(response => response.ok ? response.json() : undefined)
      .then(value => setSettings(value?.homeGym)).catch(() => undefined);
  }, []);
  if (!settings?.locations?.length) return null;
  return <section className="account-home-gym">
    <h2>Home Gym</h2>
    <p>Your preference helps set your default shop location. It does not change your membership or gym access.</p>
    <MemberHomeGymForm organisationId={settings.organisationId} locations={settings.locations} currentLocationId={settings.currentLocationId}/>
  </section>;
}
