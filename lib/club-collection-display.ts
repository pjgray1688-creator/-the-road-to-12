export function collectionReadyLabel(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return "Awaiting shelf placement";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }).format(date);
}
