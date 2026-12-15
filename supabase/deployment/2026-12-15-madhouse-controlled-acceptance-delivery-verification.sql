-- Read-only acceptance delivery and fixture check. Both emails must reach "sent"
-- before closing the window; only the signed-in test recipients redeem the links.
select c.email,c.display_name,c.acceptance_test,
  m.id membership_id,m.status membership_status,m.starts_at,m.ends_at,
  p.name product_name,p.price_minor,p.billing,p.currency,
  invitation.id invitation_id,invitation.status invitation_status,invitation.expires_at,
  intent.state email_delivery_state,intent.sent_at,intent.provider_reference,
  (select count(*) from public.club_access_credentials ac where ac.organisation_id=c.organisation_id and ac.customer_id=c.id
    and ac.permanent and ac.credential_type in ('pin','qr')) permanent_pin_qr_count,
  (select count(*) from public.club_membership_billing_arrangements a where a.organisation_id=m.organisation_id and a.membership_id=m.id) collection_arrangements,
  (select count(*) from public.club_membership_billing_obligations o where o.organisation_id=m.organisation_id and o.membership_id=m.id) collection_obligations
from public.club_customers c
join public.club_membership_holders h on h.organisation_id=c.organisation_id and h.customer_id=c.id
join public.club_memberships m on m.id=h.membership_id and m.organisation_id=h.organisation_id
join public.club_products p on p.id=m.product_id and p.organisation_id=m.organisation_id
left join lateral (select i.* from public.club_madhouse_member_activation_invitations i
  where i.organisation_id=c.organisation_id and i.customer_id=c.id order by i.created_at desc limit 1) invitation on true
left join public.club_member_notification_intents intent
  on intent.organisation_id=c.organisation_id and intent.related_type='madhouse_member_activation_invitation'
  and intent.related_id=invitation.id and intent.template_key='madhouse_member_invitation'
where c.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
  and c.acceptance_test and c.email in ('testing@r12.live','testing2@r12.live')
  and m.assignment_idempotency_key='acceptance-2026-12-15:'||c.email
order by c.email;

-- Restricted window invariants: exactly these two recipients, no campaign gate.
select control.enabled,control.campaign_enabled,recipient.email,recipient.active
from public.club_madhouse_acceptance_control control
join public.club_madhouse_acceptance_recipients recipient using(organisation_id)
where control.organisation_id='fa44592a-1593-4ad3-a621-63a4a4bcbceb'
order by recipient.email;
