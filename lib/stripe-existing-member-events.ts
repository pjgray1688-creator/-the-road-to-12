type StripeMemberEvent = { id: string; type: string; created: number; data: { object: { id: string; [key: string]: unknown } } };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stringValue = (value: unknown) => typeof value === "string" ? value : null;

export function existingMemberStripeEventPayload(event: StripeMemberEvent, stripeAccountId: string) {
  const object = event.data?.object ?? {};
  const metadata = object.metadata && typeof object.metadata === "object" ? object.metadata as Record<string, unknown> : {};
  const setup = event.type === "setup_intent.succeeded";
  const oneOff = event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded";
  const subscription = event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted";
  if (oneOff && object.mode === "setup" && typeof metadata.existing_membership_setup_id === "string") return { ignore: true as const };
  if (oneOff && object.payment_status !== "paid") return { ignore: true as const };
  const flowId = setup || subscription ? stringValue(metadata.existing_membership_setup_id) : oneOff ? stringValue(metadata.existing_membership_checkout_id) : null;
  if (!flowId || !uuid.test(flowId) || !/^evt_[A-Za-z0-9]+$/.test(event.id) || !Number.isSafeInteger(event.created) || !/^acct_[A-Za-z0-9]+$/.test(stripeAccountId)) return null;
  const consentAmount = Number(metadata.amount_minor);
  const consentDue = Number(metadata.next_due_epoch);
  if (setup && (!Number.isSafeInteger(consentAmount) || consentAmount <= 0 || typeof metadata.currency !== "string" || !/^[A-Z]{3}$/.test(metadata.currency)
    || !["weekly", "monthly", "quarterly", "annual"].includes(String(metadata.frequency)) || !Number.isSafeInteger(consentDue))) return null;
  const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : null;
  return {
    ignore: false as const,
    rpc: {
      p_flow_id: flowId,
      p_stripe_event_id: event.id,
      p_event_type: event.type,
      p_occurred_at: new Date(event.created * 1000).toISOString(),
      p_stripe_account_id: stripeAccountId,
      p_checkout_session_id: typeof object.id === "string" && object.id.startsWith("cs_") ? object.id : null,
      p_customer_id: stringValue(object.customer),
      p_setup_intent_id: setup ? stringValue(object.id) : stringValue(object.setup_intent),
      p_payment_intent_id: typeof object.payment_intent === "string" ? object.payment_intent : typeof object.id === "string" && object.id.startsWith("pi_") ? object.id : null,
      p_payment_method_id: stringValue(object.payment_method),
      p_subscription_id: typeof object.id === "string" && object.id.startsWith("sub_") ? object.id : null,
      p_payment_status: setup ? "succeeded" : oneOff ? stringValue(object.payment_status) : subscription ? stringValue(object.status) : null,
      p_amount_minor: typeof object.amount_total === "number" && Number.isSafeInteger(object.amount_total) ? object.amount_total : null,
      p_currency: currency,
      p_consent_amount_minor: setup ? consentAmount : null,
      p_consent_currency: setup ? metadata.currency : null,
      p_consent_frequency: setup ? metadata.frequency : null,
      p_consent_next_due_epoch: setup ? consentDue : null,
    },
  };
}

export function existingMemberStripeSetupStatusEvent(event: StripeMemberEvent, stripeAccountId: string) {
  if (event.type !== "checkout.session.expired" && event.type !== "setup_intent.canceled") return null;
  const object = event.data?.object ?? {};
  const metadata = object.metadata && typeof object.metadata === "object" ? object.metadata as Record<string, unknown> : {};
  const flowId = stringValue(metadata.existing_membership_setup_id);
  const objectId = stringValue(object.id);
  if (!flowId || !uuid.test(flowId) || !/^evt_[A-Za-z0-9]+$/.test(event.id)
    || !Number.isSafeInteger(event.created) || !/^acct_[A-Za-z0-9]+$/.test(stripeAccountId)
    || (event.type === "checkout.session.expired" && (!objectId?.startsWith("cs_") || object.mode !== "setup"))
    || (event.type === "setup_intent.canceled" && !objectId?.startsWith("seti_"))) return null;
  return {
    p_flow_id: flowId,
    p_stripe_event_id: event.id,
    p_event_type: event.type,
    p_stripe_account_id: stripeAccountId,
    p_provider_object_id: objectId,
  };
}
