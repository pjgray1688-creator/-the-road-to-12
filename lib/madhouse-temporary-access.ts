export function rotherhamTemporaryAccessInstructions(venueName: unknown, keyboxCode: unknown) {
  const venue = typeof venueName === "string" ? venueName.trim().toLocaleLowerCase("en-GB") : "";
  const code = typeof keyboxCode === "string" ? keyboxCode.trim() : "";
  if (venue !== "rotherham" || !code) return null;
  return `The new electronic door system is not yet operational. For temporary entry at Rotherham, use the key box code: ${code}. For further information, including lighting instructions, message the Madhouse Gym Facebook page; messages go directly to Keenan.`;
}
