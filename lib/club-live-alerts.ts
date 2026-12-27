type Row = Record<string, unknown>;
const day = 86400000;
export function liveAlerts(data: Row, now = Date.now()): Row {
  const rows = (key: string): Row[] => Array.isArray(data[key]) ? data[key] : [];
  const time = (date: unknown) => Date.parse(String(date));
  const registered = rows("new_customers").filter(row => {
    const date = time(row.created_at);
    return date <= now && date >= now - 7 * day;
  }).sort((a,b) => time(b.created_at) - time(a.created_at));
  const open = new Map<string, Row>();
  for (const row of rows("failed_payments")) {
    if (!row.membership_id || !["grace","overdue","failed","retry_scheduled"].includes(String(row.state))
      || !(time(row.next_due_at) <= now)) continue;
    const key = String(row.membership_id);
    const prior = open.get(key);
    if (!prior || time(row.next_due_at) < time(prior.next_due_at)) open.set(key, row);
  }
  const grace: Row[] = [], expired: Row[] = [], review: Row[] = [];
  for (const row of open.values()) {
    const deadline = time(row.grace_expires_at ?? "") || time(row.next_due_at) + 7 * day;
    if (row.state === "overdue" || (row.state === "grace" && now >= deadline)) expired.push(row);
    else if (row.state === "grace") grace.push(row);
    else review.push(row);
  }
  return { ...data, new_customers: registered, in_grace: grace, grace_expired: expired, payment_review: review };
}
