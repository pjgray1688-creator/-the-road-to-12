"use client";

import { useState } from "react";
import { MADHOUSE_READINESS_QUESTIONS, readinessGuidance, readinessNeedsAdvice, type ReadinessAnswer, type ReadinessAnswers } from "@/lib/madhouse-health-screening-content";

type ReadinessScreening = { id: string; title: string; questions: Array<{ key: string; text: string }>; declarationId: string };

export function MadhouseCouplesApplicant({ screening }: { screening: ReadinessScreening }) {
  const [answers, setAnswers] = useState<Partial<ReadinessAnswers>>({});
  const complete = MADHOUSE_READINESS_QUESTIONS.every(question => answers[question.key as keyof ReadinessAnswers] === "yes" || answers[question.key as keyof ReadinessAnswers] === "no" || answers[question.key as keyof ReadinessAnswers] === "unsure");
  const needsAdvice = complete && readinessNeedsAdvice(answers as ReadinessAnswers);
  const [adviceAcknowledged, setAdviceAcknowledged] = useState(false);
  return <section className="mhp-form-section" aria-labelledby="couple-applicant-heading">
    <h3 id="couple-applicant-heading">Second member details</h3>
    <p>Enter the other member’s own details. They must personally review the agreement, privacy notice and health screening before you continue.</p>
    <div className="mhp-grid"><label>First name<input name="secondFirstName" autoComplete="given-name" required /></label><label>Surname<input name="secondLastName" autoComplete="family-name" required /></label></div>
    <div className="mhp-grid"><label>Email<input name="secondEmail" type="email" autoComplete="email" required /></label><label>Mobile<input name="secondPhone" type="tel" autoComplete="tel" required pattern={"^(?:\\+44|0)\\s?7(?:\\d\\s?){9}$"} title="Enter a UK mobile number, for example 07700 900123 or +44 7700 900123." /></label></div>
    <input type="hidden" name="secondScreeningVersionId" value={screening.id} />
    <input type="hidden" name="secondDeclarationVersionId" value={screening.declarationId} />
    <input type="hidden" name="secondScreeningComplete" value={complete && (!needsAdvice || adviceAcknowledged) ? "true" : "false"} />
    <input type="hidden" name="secondScreeningAnswers" value={JSON.stringify(answers)} />
    <fieldset className="mhp-readiness-question"><legend>{screening.title} · second member</legend>
      {screening.questions.map(question => { const key = question.key as keyof ReadinessAnswers; return <div className="mhp-readiness-options" key={question.key}><strong>{question.text}</strong>{(["yes", "no", "unsure"] as ReadinessAnswer[]).map(answer => <label key={answer}><input type="radio" name={`second-health-${question.key}`} required checked={answers[key] === answer} onChange={() => setAnswers(current => ({ ...current, [key]: answer }))} />{answer === "yes" ? "Yes" : answer === "no" ? "No" : "Unsure"}</label>)}</div>; })}
    </fieldset>
    {needsAdvice ? <aside role="note"><strong>Further advice is recommended for the second member</strong><p>{readinessGuidance(answers as ReadinessAnswers)}</p><label className="mhp-consent"><input type="checkbox" name="secondAdviceAcknowledged" value="true" checked={adviceAcknowledged} onChange={event => setAdviceAcknowledged(event.target.checked)} />The second member understands and will seek appropriate advice before exercising</label></aside> : null}
    <label className="mhp-consent"><input type="checkbox" name="secondConsentAttested" value="true" required />The second member has personally reviewed and accepted the current Madhouse membership agreement and privacy notice</label>
  </section>;
}
