"use client";

import { authPasswordRequirementState } from "@/lib/auth-password-policy";

export function PasswordRequirements({ password }: { password: string }) {
  const requirements = authPasswordRequirementState(password);
  return <ul className="password-requirements" aria-label="Password requirements" role="list">
    {requirements.map(requirement => <li key={requirement.id} className={requirement.met ? "is-met" : "is-unmet"}>
      <span aria-hidden="true">{requirement.met ? "✓" : "○"}</span>
      <span>{requirement.label}</span>
      <span className="sr-only">{requirement.met ? "met" : "not met"}</span>
    </li>)}
  </ul>;
}
