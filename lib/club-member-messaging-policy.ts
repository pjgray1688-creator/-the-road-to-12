export type BroadcastDeliveryCounts = { total: number; memberAppAndEmail: number; emailOnly: number };

export function validDirectMessage(title: string, body: string): boolean {
  const cleanTitle = title.trim();
  const cleanBody = body.trim();
  return cleanTitle.length >= 3 && cleanTitle.length <= 100 && cleanBody.length >= 5 && cleanBody.length <= 1500;
}

export function broadcastDeliveryCounts(recipients: Array<{ customer_id: string; user_id: string | null }>): BroadcastDeliveryCounts {
  const unique = new Map<string, string | null>();
  for (const recipient of recipients) {
    unique.set(recipient.customer_id, recipient.user_id);
  }
  let memberAppAndEmail = 0;
  for (const userId of unique.values()) if (userId) memberAppAndEmail++;
  return { total: unique.size, memberAppAndEmail, emailOnly: unique.size - memberAppAndEmail };
}
