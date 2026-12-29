export function renderMadhouseTransformationPayPalRequestEmail(input: { memberName: string; memberEmail: string; intakeCode: string; amountMinor: number; reference: string }) {
  const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
  const amount = `£${(input.amountMinor / 100).toFixed(2)}`;
  const subject = `Madhouse PayPal Pay in 3 request · ${input.reference}`;
  const text = `A member requested a PayPal Pay in 3 payment link.\n\nMember: ${input.memberName}\nEmail: ${input.memberEmail}\nProgramme intake: ${input.intakeCode}\nQuoted package price: ${amount}\nRequest reference: ${input.reference}\n\nPlease contact the member with a PayPal link, subject to PayPal approval. No payment has been collected or enrolment activated.`;
  const html = `<h1>PayPal Pay in 3 request</h1><p>A member requested a payment link for the Madhouse transformation programme.</p><p><b>Member:</b> ${escapeHtml(input.memberName)}<br><b>Email:</b> ${escapeHtml(input.memberEmail)}<br><b>Programme intake:</b> ${escapeHtml(input.intakeCode)}<br><b>Quoted package price:</b> ${amount}<br><b>Request reference:</b> ${escapeHtml(input.reference)}</p><p>No payment has been collected or enrolment activated. Please contact the member with a PayPal payment link, subject to PayPal approval.</p>`;
  return { subject, text, html };
}
