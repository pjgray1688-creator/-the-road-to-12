import { createHmac, randomBytes } from "node:crypto";
import PDFDocument from "pdfkit";
import type { ReadinessAnswers } from "./madhouse-health-screening-content";

export type HealthPdfDocument = { filename: string; content: Buffer; encrypted: boolean };
export type HealthPdfContext = {
  name: string;
  email: string;
  completedAt: string;
  screeningTitle: string;
  screeningVersion: string;
  questions: Array<{ key: string; text: string }>;
  answers?: ReadinessAnswers;
  privateScreening: boolean;
  declarationTitle: string;
  declarationVersion: string;
  declarationBody: string;
  termsVersion: string;
  termsContent: string;
  termsAcceptedAt: string;
};

function documentBuffer(title: string, sections: Array<{ heading?: string; body: string }>, password?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const document = new PDFDocument({
      size: "A4", margin: 56, pdfVersion: password ? "1.7ext3" : "1.7",
      ...(password ? { userPassword: password, ownerPassword: randomBytes(32).toString("base64"), permissions: { printing: "highResolution" as const, modifying: false, copying: false, annotating: false, fillingForms: false, contentAccessibility: true, documentAssembly: false } } : {}),
      info: { Title: title, Author: "Madhouse Gym", Subject: "Confidential member document" },
    });
    document.on("data", chunk => chunks.push(Buffer.from(chunk)));
    document.on("error", reject);
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.font("Helvetica-Bold").fontSize(20).fillColor("#31104f").text("MADHOUSE GYM");
    document.moveDown(.25).font("Helvetica").fontSize(9).fillColor("#555").text("ROTHERHAM & CARLTON");
    document.moveDown(1).font("Helvetica-Bold").fontSize(16).fillColor("#17131b").text(title);
    document.moveDown(.7).font("Helvetica").fontSize(10).fillColor("#17131b");
    for (const section of sections) {
      if (section.heading) document.moveDown(.5).font("Helvetica-Bold").fontSize(11).text(section.heading);
      document.moveDown(.2).font("Helvetica").fontSize(10).text(section.body, { lineGap: 3 });
    }
    document.end();
  });
}

function safeName(value: string) { return value.replace(/[\r\n<>]/g, " ").trim().slice(0, 160) || "Member"; }

export async function createMadhouseHealthPdfs(context: HealthPdfContext, answerPdfPassword?: string): Promise<HealthPdfDocument[]> {
  const name = safeName(context.name);
  const completed = new Date(context.completedAt).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "long", timeStyle: "short" });
  const answerSections = context.questions.map(question => ({
    heading: question.text,
    body: context.answers ? (context.answers[question.key as keyof ReadinessAnswers] ?? "not recorded") : "Completed privately; answers were not saved.",
  }));
  const advice = context.answers && Object.values(context.answers).some(answer => answer === "yes" || answer === "unsure")
    ? "Your answers indicated that you should seek appropriate medical advice before exercising. This screening is not a diagnosis or medical clearance."
    : "This screening is not medical clearance. Exercise within your abilities and seek advice if your health or circumstances change.";
  const parq = await documentBuffer("Madhouse Gym Exercise Readiness Questionnaire", [
    { body: `Member: ${name}\nEmail: ${safeName(context.email)}\nCompleted: ${completed}\nScreening: ${context.screeningVersion}` },
    ...(!context.answers ? [{ heading: "Privacy", body: "This screening was completed privately. Your answers were not saved, so this copy cannot reproduce them." }] : []),
    ...answerSections,
    { heading: "Guidance", body: advice },
  ], answerPdfPassword);
  const declaration = await documentBuffer("Health and Safety Declaration", [
    { body: `Accepted by: ${name}\nEmail: ${safeName(context.email)}\nAccepted: ${completed}\nVersion: ${context.declarationVersion}` },
    { body: context.declarationBody },
  ]);
  const terms = await documentBuffer("Membership Terms and Conditions", [
    { body: `Member: ${name}\nEmail: ${safeName(context.email)}\nAccepted: ${new Date(context.termsAcceptedAt).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "long", timeStyle: "short" })}\nVersion: ${context.termsVersion}` },
    { body: context.termsContent },
  ]);
  return [
    { filename: "Completed Exercise Readiness Questionnaire.pdf", content: parq, encrypted: Boolean(answerPdfPassword) },
    { filename: "Health and Safety Declaration.pdf", content: declaration, encrypted: false },
    { filename: "Membership Terms and Conditions.pdf", content: terms, encrypted: false },
  ];
}

export function deriveMadhouseHealthPdfPassword(userId: string, recordId: string, secret = process.env.R12_MADHOUSE_HEALTH_DOCUMENT_PASSWORD_KEY ?? "") {
  const key = Buffer.from(secret, "base64");
  if (key.length !== 32 || !userId || !recordId) throw new Error("health_document_password_unavailable");
  return createHmac("sha256", key).update(`${userId}:${recordId}`, "utf8").digest("base64url").slice(0, 32);
}
