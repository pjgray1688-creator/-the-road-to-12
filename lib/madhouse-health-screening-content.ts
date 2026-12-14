export const MADHOUSE_SCREENING_VERSION = "madhouse-readiness-original-v1";
export const MADHOUSE_DECLARATION_VERSION = "madhouse-health-safety-2026-12-14-v1";
export const MADHOUSE_SCREENING_SOURCE_URL = "https://acsm.org/wp-content/uploads/2024/12/ACSM-Certified-Personal-Trainer-Exam-Content-Outline.pdf#page=2";

/** Original screening prompts informed by ACSM preparticipation screening guidance; not a diagnosis or medical clearance. */
export const MADHOUSE_READINESS_QUESTIONS = [
  { key: "cardiovascular_diagnosis", text: "Has a health professional ever told you that you have a heart or circulatory condition that may affect exercise?" },
  { key: "chest_discomfort", text: "Do you experience chest discomfort during physical activity or at rest?" },
  { key: "dizziness_or_fainting", text: "Have you recently experienced dizziness, fainting, or loss of consciousness that may affect exercise?" },
  { key: "unusual_breathlessness", text: "Do you have unusual shortness of breath at rest or during light activity?" },
  { key: "medical_condition", text: "Do you have a medical condition, injury, symptoms, or treatment that you are unsure how to manage safely during exercise?" },
  { key: "movement_limitation", text: "Do you have a bone, joint, or movement problem that physical activity could make worse?" },
  { key: "professional_advice", text: "Has a health professional advised you to exercise only under their guidance or to avoid particular activities?" },
] as const;

export type ReadinessAnswer = "yes" | "no" | "unsure";
export type ReadinessAnswers = Record<(typeof MADHOUSE_READINESS_QUESTIONS)[number]["key"], ReadinessAnswer>;
export function readinessNeedsAdvice(answers: ReadinessAnswers) {
  return MADHOUSE_READINESS_QUESTIONS.some(question => answers[question.key] === "yes" || answers[question.key] === "unsure");
}

export function readinessGuidance(answers: ReadinessAnswers) {
  return readinessNeedsAdvice(answers)
    ? "Your answers suggest you should seek appropriate medical advice before exercising. This screening is not a diagnosis or medical clearance. If symptoms are urgent, contact an appropriate healthcare professional."
    : "Your answers did not identify a reason for additional medical advice in this screening. This is not medical clearance; exercise within your abilities and seek advice if your health or circumstances change.";
}

export const MADHOUSE_HEALTH_DECLARATION = `Health, Safety and Exercise Declaration

By accepting this declaration, I confirm that:

- I understand that physical exercise carries an inherent risk of injury.
- I am responsible for exercising within my own abilities and physical limitations.
- If I have a medical condition, injury, symptoms or any other concern that may affect my ability to exercise safely, I will seek appropriate medical advice before participating.
- I will stop exercising if I experience chest pain, dizziness, unusual shortness of breath, significant pain or other concerning symptoms.
- I will use equipment safely, follow gym rules and seek assistance where necessary.
- I understand that Madhouse Gym operates during unstaffed hours and that staff may not always be available to provide assistance.
- I will reassess my suitability to exercise if my health or circumstances change.

Nothing in this declaration excludes or restricts Madhouse Gym's liability for negligence or affects my statutory rights.

I confirm that I have read, understood and accepted this health and safety declaration.`;
