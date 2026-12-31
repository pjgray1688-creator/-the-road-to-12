"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { changeSharedMembershipResponsiblePayerAction, searchMembershipHouseholdCandidatesAction, setMembershipHouseholdMemberAction, updateMembershipHouseholdRoleAction } from "@/app/club/members/actions";

export type HouseholdPerson = { id: string; displayName: string; email?: string; memberReference?: string; dateOfBirth?: string };
export type HouseholdHolder = { customerId: string; displayName: string; billingContact: boolean; coverageRole?: "adult" | "child" | "other"; email?: string; memberReference?: string; dateOfBirth?: string; accountLinked?: boolean; accessAllowed?: boolean | null; accessState?: string | null };

function likelyRole(dateOfBirth?: string): "adult" | "child" | "other" {
  if (!dateOfBirth) return "other";
  const today = new Date();
  const dob = new Date(`${dateOfBirth.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(dob.getTime()) || dob > today) return "other";
  let age = today.getUTCFullYear() - dob.getUTCFullYear();
  if (today.getUTCMonth() < dob.getUTCMonth() || (today.getUTCMonth() === dob.getUTCMonth() && today.getUTCDate() < dob.getUTCDate())) age--;
  return age < 18 ? "child" : "adult";
}

export function HouseholdPersonPicker({ organisationId, membershipId, excludedCustomerIds = [], onSelect, onRoleChange, heading = "Find an existing member", actionLabel = "Add member", onAdd, initialRole = "other" }: {
  organisationId: string; membershipId: string; excludedCustomerIds?: string[]; selectedCustomerId?: string;
  onSelect?: (person: HouseholdPerson | undefined) => void; onRoleChange?: (role: "adult" | "child" | "other") => void; heading?: string; actionLabel?: string;
  onAdd?: (person: HouseholdPerson, role: "adult" | "child" | "other", reason: string) => Promise<{ ok: boolean; error?: string }>;
  initialRole?: "adult" | "child" | "other";
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<HouseholdPerson[]>([]);
  const [selected, setSelected] = useState<HouseholdPerson>();
  const [role, setRole] = useState<"adult" | "child" | "other">(initialRole);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const available = results.filter(person => !excludedCustomerIds.includes(person.id));
  const search = () => startTransition(async () => {
    setMessage("");
    const result = await searchMembershipHouseholdCandidatesAction({ organisationId, membershipId, query });
    if (!result.ok) { setResults([]); setMessage(result.error); return; }
    setResults(result.candidates);
    setSelected(undefined);
    onSelect?.(undefined);
    if (!result.candidates.length) setMessage("No matching member found in this organisation.");
  });
  const submit = () => {
    if (!selected || reason.trim().length < 3) return;
    if (onAdd) startTransition(async () => {
      setMessage("");
      const result = await onAdd(selected, role, reason.trim());
      if (!result.ok) { setMessage(result.error ?? "Household member could not be added."); return; }
      setMessage("Member added to the household."); setQuery(""); setResults([]); setSelected(undefined); setReason(""); router.refresh();
    });
  };
  return <div className="membership-household-picker">
    <label>{heading}<div className="membership-household-search"><input value={query} maxLength={100} placeholder="Name, email or membership reference" onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); search(); } }} /><button type="button" className="secondary" disabled={pending || query.trim().length < 2} onClick={search}>{pending ? "Searching…" : "Search"}</button></div></label>
    {available.length ? <ul className="membership-household-results" aria-label="Matching members">{available.map(person => <li key={person.id}><button type="button" className={selected?.id === person.id ? "selected" : ""} onClick={() => { const suggested = likelyRole(person.dateOfBirth); setSelected(person); setRole(suggested); onSelect?.(person); onRoleChange?.(suggested); }}><strong>{person.displayName}</strong><span>{[person.email, person.memberReference ? `Member ${person.memberReference}` : null, person.dateOfBirth ? `DOB recorded ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${person.dateOfBirth.slice(0, 10)}T12:00:00Z`))}` : "DOB not recorded"].filter(Boolean).join(" · ")}</span></button></li>)}</ul> : null}
    {selected ? <><label>Household classification<select value={role} onChange={event => { const value = event.target.value as typeof role; setRole(value); onRoleChange?.(value); }}><option value="adult">Adult</option><option value="child">Junior</option><option value="other">Needs review</option></select></label>{onAdd ? <><label>Reason<input value={reason} maxLength={500} onChange={event => setReason(event.target.value)} placeholder="For example, member confirmed at reception" /></label><button type="button" className="secondary" disabled={pending || reason.trim().length < 3} onClick={submit}>{pending ? "Saving…" : actionLabel}</button></> : null}</> : null}
    {message ? <p role="status">{message}</p> : null}
  </div>;
}

export function ClubMembershipHousehold({ organisationId, membershipId, holders, canManage }: {
  organisationId: string; membershipId: string; holders: HouseholdHolder[]; canManage: boolean;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [roleDraft, setRoleDraft] = useState<Record<string, "adult" | "child" | "other">>({});
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const change = (customerId: string, action: "add" | "remove", coverageRole: "adult" | "child" | "other" = "other") => {
    if (reason.trim().length < 3) { setMessage("Add a short reason before saving."); return; }
    startTransition(async () => {
      const result = await setMembershipHouseholdMemberAction({ organisationId, membershipId, customerId, action, reason, coverageRole });
      setMessage(result.ok ? action === "add" ? "Member added to the shared membership." : "Member removed. The membership remains active for its other holders." : result.error ?? "Household members couldn’t be updated.");
      if (result.ok) { setReason(""); router.refresh(); }
    });
  };
  const updateRole = (holder: HouseholdHolder) => {
    const coverageRole = roleDraft[holder.customerId] ?? holder.coverageRole ?? "other";
    if (coverageRole === holder.coverageRole) return;
    if (reason.trim().length < 3) { setMessage("Add a short reason before saving the classification."); return; }
    startTransition(async () => {
      const result = await updateMembershipHouseholdRoleAction({ organisationId, membershipId, customerId: holder.customerId, coverageRole, reason });
      setMessage(result.ok ? `${holder.displayName} is now classified as ${coverageRole === "child" ? "Junior" : coverageRole === "adult" ? "Adult" : "Needs review"}.` : result.error);
      if (result.ok) { setReason(""); router.refresh(); }
    });
  };
  const changePayer = (holder: HouseholdHolder) => {
    if (reason.trim().length < 8) { setMessage("Add a clear reason before changing the responsible payer."); return; }
    if (!window.confirm(`Make ${holder.displayName} responsible for this shared membership? Existing payment arrangements and payment history will not be transferred or changed.`)) return;
    startTransition(async () => {
      const result = await changeSharedMembershipResponsiblePayerAction({ organisationId, membershipId, payerCustomerId: holder.customerId, reason: reason.trim() });
      setMessage(result.ok ? `${holder.displayName} is now the responsible household payer.` : result.error);
      if (result.ok) { setReason(""); router.refresh(); }
    });
  };
  const addPerson = async (person: HouseholdPerson, coverageRole: "adult" | "child" | "other", reasonText: string) => {
    const result = await setMembershipHouseholdMemberAction({ organisationId, membershipId, customerId: person.id, action: "add", reason: reasonText, coverageRole });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true };
  };
  return <section className="membership-household" aria-label="Household membership">
    <div className="membership-household-heading"><strong>Household members</strong><span>{holders.length} covered</span></div>
    {holders.map(holder => <div className="membership-household-person" key={holder.customerId}>
      <div className="membership-household-person-facts"><strong><Link href={`/club/members/customer/${encodeURIComponent(holder.customerId)}?org=${encodeURIComponent(organisationId)}`}>{holder.displayName}</Link></strong><small>{holder.billingContact ? "Responsible payer" : "Covered member"}{holder.email ? ` · ${holder.email}` : " · No email on record"}</small><small>{holder.accountLinked ? "R12 account linked" : "R12 account not linked"} · {holder.accessAllowed == null ? "Access status unavailable" : holder.accessAllowed ? "Access eligible" : `Access ${holder.accessState ?? "not eligible"}`}</small></div>
      {canManage ? <label className="membership-household-role">Classification<select value={roleDraft[holder.customerId] ?? holder.coverageRole ?? "other"} onChange={event => setRoleDraft(value => ({ ...value, [holder.customerId]: event.target.value as "adult" | "child" | "other" }))}><option value="adult">Adult</option><option value="child">Junior</option><option value="other">Needs review</option></select></label> : <span>{holder.coverageRole === "child" ? "Junior" : holder.coverageRole === "adult" ? "Adult" : "Needs review"}</span>}
      {canManage && roleDraft[holder.customerId] && roleDraft[holder.customerId] !== holder.coverageRole ? <button type="button" className="secondary" disabled={pending} onClick={() => updateRole(holder)}>Save classification</button> : null}
      {canManage ? <button type="button" className="secondary" disabled={pending || holder.billingContact || holders.length <= 1} title={holder.billingContact ? "The responsible payer cannot be removed before billing ownership is changed" : undefined} onClick={() => change(holder.customerId, "remove")}>Remove from household</button> : null}
      {canManage && !holder.billingContact ? <button type="button" className="secondary" disabled={pending || reason.trim().length < 8} onClick={() => changePayer(holder)}>Make responsible payer</button> : null}
    </div>)}
    {canManage ? <><label>Reason for household change<input value={reason} minLength={8} maxLength={500} onChange={event => setReason(event.target.value)} placeholder="For example, payer change agreed at reception" /></label><p className="muted">Changing payer does not transfer a Stripe or GoCardless arrangement. Settle any outstanding period and verify provider ownership first.</p><HouseholdPersonPicker organisationId={organisationId} membershipId={membershipId} excludedCustomerIds={holders.map(holder => holder.customerId)} onAdd={addPerson} /></> : null}
    {message ? <p role="status" className="muted">{message}</p> : null}
  </section>;
}
