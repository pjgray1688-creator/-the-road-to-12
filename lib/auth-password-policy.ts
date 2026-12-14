export const AUTH_PASSWORD_MIN_LENGTH = 12;
export const AUTH_PASSWORD_MAX_LENGTH = 1024;

export type AuthPasswordIssue = "invalid_length" | "missing_lowercase" | "missing_uppercase" | "missing_digit" | "missing_special" | "mismatch";
const AUTH_PASSWORD_SPECIAL_CHARACTERS = "!@#$%^&*()_+-=[]{};':\"|<>?,./`~\\";
const hasSpecialCharacter = (value: string) => [...AUTH_PASSWORD_SPECIAL_CHARACTERS].some(character => value.includes(character));

export const AUTH_PASSWORD_REQUIREMENTS = [
  { id: "length", label: `At least ${AUTH_PASSWORD_MIN_LENGTH} characters`, test: (value: string) => value.length >= AUTH_PASSWORD_MIN_LENGTH && value.length <= AUTH_PASSWORD_MAX_LENGTH },
  { id: "lowercase", label: "A lowercase letter", test: (value: string) => /[a-z]/.test(value) },
  { id: "uppercase", label: "An uppercase letter", test: (value: string) => /[A-Z]/.test(value) },
  { id: "digit", label: "A number", test: (value: string) => /[0-9]/.test(value) },
  { id: "special", label: "A special character", test: hasSpecialCharacter },
] as const;

export function authPasswordRequirementState(password: string) {
  return AUTH_PASSWORD_REQUIREMENTS.map(requirement => ({ ...requirement, met: requirement.test(password) }));
}

export function validateAuthPassword(password: string, confirmation?: string): AuthPasswordIssue | null {
  if (typeof password !== "string" || (confirmation !== undefined && typeof confirmation !== "string")) return "invalid_length";
  if (password.length < AUTH_PASSWORD_MIN_LENGTH || password.length > AUTH_PASSWORD_MAX_LENGTH) return "invalid_length";
  if (!/[a-z]/.test(password)) return "missing_lowercase";
  if (!/[A-Z]/.test(password)) return "missing_uppercase";
  if (!/[0-9]/.test(password)) return "missing_digit";
  if (!hasSpecialCharacter(password)) return "missing_special";
  if (confirmation !== undefined && password !== confirmation) return "mismatch";
  return null;
}

export function authPasswordIssueMessage(issue: AuthPasswordIssue | null) {
  switch (issue) {
    case "invalid_length": return `Use between ${AUTH_PASSWORD_MIN_LENGTH} and ${AUTH_PASSWORD_MAX_LENGTH} characters.`;
    case "missing_lowercase": return "Add at least one lowercase letter.";
    case "missing_uppercase": return "Add at least one uppercase letter.";
    case "missing_digit": return "Add at least one number.";
    case "missing_special": return "Add at least one special character, such as ! or #.";
    case "mismatch": return "Passwords do not match.";
    default: return "Your password meets the requirements.";
  }
}
