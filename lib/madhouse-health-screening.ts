import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { MADHOUSE_READINESS_QUESTIONS, type ReadinessAnswers } from "./madhouse-health-screening-content";

export function validReadinessAnswers(value: unknown): value is ReadinessAnswers {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === MADHOUSE_READINESS_QUESTIONS.length
    && MADHOUSE_READINESS_QUESTIONS.every(question => record[question.key] === "yes" || record[question.key] === "no" || record[question.key] === "unsure");
}

function keyFromSecret(secret: string) {
  let key: Buffer;
  try { key = Buffer.from(secret, "base64"); } catch { throw new Error("health_encryption_key_invalid"); }
  if (key.length !== 32) throw new Error("health_encryption_key_invalid");
  return key;
}

export function healthAnswerEncryptionReady(secret = process.env.R12_MADHOUSE_HEALTH_ENCRYPTION_KEY ?? "") {
  try { keyFromSecret(secret); return true; } catch { return false; }
}

export function healthDocumentPasswordReady(secret = process.env.R12_MADHOUSE_HEALTH_DOCUMENT_PASSWORD_KEY ?? "") {
  try { keyFromSecret(secret); return true; } catch { return false; }
}

export function encryptReadinessAnswers(input: { userId: string; version: string; answers: ReadinessAnswers; secret?: string }) {
  const key = keyFromSecret(input.secret ?? process.env.R12_MADHOUSE_HEALTH_ENCRYPTION_KEY ?? "");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${input.userId}:${input.version}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(input.answers), "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

export function decryptReadinessAnswers(input: { userId: string; version: string; ciphertext: string; iv: string; tag: string; secret?: string }): ReadinessAnswers {
  const key = keyFromSecret(input.secret ?? process.env.R12_MADHOUSE_HEALTH_ENCRYPTION_KEY ?? "");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(input.iv, "base64"));
  decipher.setAAD(Buffer.from(`${input.userId}:${input.version}`, "utf8"));
  decipher.setAuthTag(Buffer.from(input.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(input.ciphertext, "base64")), decipher.final()]).toString("utf8");
  const parsed: unknown = JSON.parse(plain);
  if (!validReadinessAnswers(parsed)) throw new Error("health_answers_invalid");
  return parsed;
}


