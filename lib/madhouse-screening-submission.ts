import { MADHOUSE_READINESS_QUESTIONS, type ReadinessAnswer, type ReadinessAnswers } from "./madhouse-health-screening-content";

/** Build only the server contract's explicit answer strings; booleans are rejected. */
export function parseMadhouseScreeningAnswers(value: unknown): ReadinessAnswers | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const expected = MADHOUSE_READINESS_QUESTIONS.map(question => question.key);
  if (Object.keys(source).length !== expected.length || Object.keys(source).some(key => !expected.includes(key as typeof expected[number]))) return undefined;
  const answers: Partial<ReadinessAnswers> = {};
  for (const key of expected) {
    const answer = source[key];
    if (answer !== "yes" && answer !== "no" && answer !== "unsure") return undefined;
    answers[key] = answer as ReadinessAnswer;
  }
  return answers as ReadinessAnswers;
}
