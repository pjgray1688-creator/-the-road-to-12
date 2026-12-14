# Historical Madhouse Production release: migration ledger comparison

> Superseded for this final release by [`2026-12-14-madhouse-final-production-migration-sequence.md`](2026-12-14-madhouse-final-production-migration-sequence.md). Retained as historical diagnostic context; do not use its older candidate list as the final execution sequence.

**Release candidate:** branch `launch/madhouse-release-candidate-2026-12-13` (software release not yet authorized/deployed; use the published branch head as the exact commit).
**Scope:** the consolidated candidate and its runtime dependencies for existing-member rollout, payments, access, notifications and commerce. This replaces the overlapping December Madhouse Production manifests as the single authoritative list. It does not authorize migration execution.
**Production baseline:** the existing isolated/Launch Testing comparison is not applicable. Run only the read-only query below in the Supabase Production project used by `app.r12.live`; do not use this file against Preview.

## Interpretation

- `APPLIED_CONFIRMED`: Peter confirmed applied and verified in Production. Query must show exact checksum; missing or drift is a stop condition.
- `BASELINE`: dependency of candidate software. Expected to already exist; query absent means investigate and stop before deploying dependent code.
- `CANDIDATE`: release migration whose absence is only a review result. Compare checksum, dependency and postflight before any separate application approval.
- `ROLLOUT`: required for Monday existing-member eligibility, activation, account identity or credential readiness. Compare first; applying SQL alone does not send invitations.
- `GATED_JOINING`: Glow Zone purchase and independent public joining/payment schema. Their schema is checked for application compatibility, but public joining remains disabled until approved terms and remaining requirements; the row does not enable either feature.
- Any checksum mismatch is a hard stop. This list excludes the ABE-specific category correction, isolated acceptance ledger checksum, and schedule-materialization test migration. GoCardless handover migrations are listed for runtime compatibility; R12 collection initiation remains disabled and early-January handover is separately approved.

## Unified read-only Production comparison

Confirm the SQL Editor project reference in the dashboard is the Production project for `app.r12.live` before running. Supabase SQL cannot reliably reveal its project ref. This transaction is read-only and rolls back. It does not apply or register migrations.

```sql
begin transaction read only;

select current_database() as database_name, current_user as sql_editor_role,
       to_regclass('public.r12_schema_migrations') as migration_ledger,
       to_regclass('public.club_organisations') as organisations,
       (select count(*) from public.club_organisations where slug='madhouse-gym' and active) as active_madhouse_orgs;

with expected(migration_name, expected_checksum, release_role) as (values
  ('supabase/migrations/2026-09-10-club-membership-access.sql','de37733c7c368354130e821cf04b50721ce579c7e4aaad01fd1941c98f72ed4e','BASELINE'),
  ('supabase/migrations/2026-09-12-club-membership-lifecycle.sql','feac6441f399921e95719f3b9f18d81eaaa91bc61582562652a1c05777d93838','BASELINE'),
  ('supabase/migrations/2026-09-28-club-membership-billing-dunning.sql','009a9620023b2e34de031708aaeb3a93caa0c6d0c02dc33920cea0f3d819a3ee','BASELINE'),
  ('supabase/migrations/2026-10-02-club-member-joining.sql','8df548008b742969460432ccdcbc7fe41e3ab366a616a6d1b10b1004bfcaa57f','BASELINE'),
  ('supabase/migrations/2026-10-13-glow-zone-transactional.sql','d7f87b6c6e6b5466726583bf3ec4fbd05bfea1734fd533dc932fe8e7cceebfc4','BASELINE'),
  ('supabase/migrations/2026-10-14-glow-zone-operations.sql','ec2f8fa4725e0ecfacb9aa177a1ba6a698b6b8fb7d86a12f23826669f933fe85','BASELINE'),
  ('supabase/migrations/2026-10-15-glow-zone-reception-sales.sql','33a47252b36bd3c3969830dff6d6adb0d92dda2a06374d60a09f41f27fffbf6e','BASELINE'),
  ('supabase/migrations/2026-11-04-madhouse-apparel-orders.sql','2945caa0cfcdedabc4079c1697194554097c217bb88ef6d889ca04634dbd0886','BASELINE'),
  ('supabase/migrations/2026-11-04-madhouse-website-shop.sql','e3f319515e8687789ab55e720557468884b83347bb82fb7532d3d8ef8b2f18d0','BASELINE'),
  ('supabase/migrations/2026-11-04-madhouse-website-shop-controls.sql','8ca26b026de845993f9f4308ee4193aae701eba96999834a299938441607360e','BASELINE'),
  ('supabase/migrations/2026-11-05-madhouse-apparel-checkout-compat.sql','6f109c33334877acc3754949f589474e81dc71d739c6118255d8fd21307554ea','BASELINE'),
  ('supabase/migrations/2026-11-05-madhouse-apparel-guest-checkout.sql','beb5494774776b49a0ecf991cf44d0bb054ac70d19ddc7d21658b9feea4ad3cc','BASELINE'),
  ('supabase/migrations/2026-11-05-madhouse-apparel-quote.sql','fae385f4b7ee23d350e0f04162ed2a187da5d4e700357edd95d8a00f4972fd80','BASELINE'),
  ('supabase/migrations/2026-11-13-club-glow-management-report-rpc.sql','52d1da6a99ededeb133a46714369a079a2a272993688cff21f879ef408602e4e','BASELINE'),
  ('supabase/migrations/2026-11-20-club-versioned-join-health-declarations.sql','1d7b52f2cbb07268988ed6e8eb2d0b4f585b69bd92d76291aa0ea1ba15a29bc1','BASELINE'),
  ('supabase/migrations/2026-11-21-notification-engine.sql','24454d3797d3bf58b64142ceba829540ce5d9e5d03f8d99afa30c22b15b078a1','BASELINE'),
  ('supabase/migrations/2026-12-01-gocardless-account-routing.sql','fc34082ea0bb09ac6723a10d76124503629ab89dd161ab2735b763fc28d54df7','BASELINE'),
  ('supabase/migrations/2026-12-01-gocardless-dual-account-webhook-observations.sql','28b30bba7a1b0fa7b144ec879bb51bd05bcead1a8a57e07e37573f3034195c76','BASELINE'),
  ('supabase/migrations/2026-12-02-gocardless-recurring-collections.sql','5e6c61a34cfa2789c9fc80c3c6aa24217580acb7444b55996e30ea128fee7981','BASELINE'),
  ('supabase/migrations/2026-12-03-gocardless-verified-arrangement-linking.sql','79617c0242570575b90adf0e9cbe086d8a949ce91e0f71daf50b4676ea7cf161','BASELINE'),
  ('supabase/migrations/2026-12-03-member-import-and-access.sql','881a726a4a8c3014d6a690eb54520f859eb42536de4a28cd9ee7ec760234558a','BASELINE'),
  ('supabase/migrations/2026-12-04-member-pin-qr-access-pass.sql','37032575e89c4d9dfb03b0e9ab0fafa56227da24bf9b7d67dc1ab081e092003b','BASELINE'),
  ('supabase/migrations/2026-12-05-madhouse-shared-scheduling.sql','119c782eed22e15c0c5194ba9b2bb8b7fd0a6264317cf411fee704ac59550d43','BASELINE'),
  ('supabase/migrations/2026-12-08-notification-claim-recovery.sql','86776d7c97e46375ec8549972f49d89ee35996b23a22e5c21cb10c55bf63bb6a','BASELINE'),
  ('supabase/migrations/2026-12-12-membership-access-lifecycle.sql','fcec966006b35943a38b99d3cc9eed9caba091dd99f60cd2826b504bd371facc','BASELINE'),
  ('supabase/migrations/2026-12-13-member-age-induction-access-eligibility.sql','86c68d0bf09ab5b908d83ee6aa4ac5f717ed0892184e262b9b7ccabf0afc9e0a','BASELINE'),
  ('supabase/migrations/2026-12-13-stripe-webhook-classification-ledger.sql','dc8c856d2cfb14b486bb5399a42c9cf2ed31d227b95f8d7eb4eda3c7ca1a64de','APPLIED_CONFIRMED'),
  ('supabase/migrations/2026-12-13-stripe-webhook-connect-event-context.sql','178b7f0e458560dcef606747a758a6dc63fa5c22b5fc78acc276e71af87998e7','APPLIED_CONFIRMED'),
  ('supabase/migrations/2026-12-15-madhouse-staff-entry-access-reconciliation.sql','aefa230806d3fa5718d8664310399906e0718dd533461b0c7fed27c3e667fe75','BASELINE'),
  ('supabase/migrations/2026-12-17-madhouse-membership-only-directory.sql','f0515ebfb7c5d485c87a94e1e4d176d3998a091310d4daa462028cf95bb08c9b','BASELINE'),
  ('supabase/migrations/2026-12-25-notification-generator-null-safe-auth-lookup.sql','682b089bb390ede7d0c6a32b064cd1b9c1fc47e885530ad60c864c431c1456e5','BASELINE'),
  ('supabase/migrations/2026-12-26-notification-generator-record-alias-safety.sql','292b63bea16d2e80618d9a75007c9c24fcbde5e760ccdb8be0522f7c9a0f21bc','BASELINE'),
  ('supabase/migrations/2027-01-09-madhouse-class-payments-and-register.sql','55e2fb75ebb130a6da06ba04c9eb07b235dadc114b42fb36627f75750e5a5fba','BASELINE'),
  ('supabase/migrations/2027-01-11-stripe-membership-subscriptions.sql','e09936d8991e337d65aa1ac4cbbaa56fbe25c088f9d9be0b1b706a8da8602f9e','BASELINE'),
  ('supabase/migrations/2027-01-12-two-stripe-merchant-isolation.sql','f89a058a73cb627720aca3246bae91c3be8a0e33fa08abc1a369b349fcc37c31','BASELINE'),
  ('supabase/migrations/2027-01-16-stripe-merchant-category-guards.sql','72424b960de9daaedef2d14e08b6ac3c302ca470de6271e01ff5bd49e93351f2','BASELINE'),
  ('supabase/migrations/2027-01-20-glow-zone-pricing-and-account-read.sql','b4b0bd037b017bc570c6a1c942165097cea46bac3c9d5ba818b3187389e60fa3','BASELINE'),
  ('supabase/migrations/2027-01-20-madhouse-apparel-foundation.sql','d6baaf9dca2667798e13c0714b7068a469c17c4e23db90f491eee23daa1941eb','BASELINE'),
  ('supabase/migrations/2027-01-24-madhouse-membership-services-catalogue.sql','9f70cec4a3eea83f419200d6ece926aaf09fcd62341202e1c3bb6eab41e0fae7','BASELINE'),
  ('supabase/migrations/2027-02-02-club-fixed-term-memberships.sql','01d18fda40e2cc9c90062bb06e46e7f5d24a0a9483da81e77a68c03d08d66c9c','BASELINE'),
  ('supabase/migrations/2027-02-08-club-six-digit-door-access-pins.sql','cc674dc0bbfb5b2f91495291182dfafcec8338ffc728127a97a41d64f0b843bb','BASELINE'),
  ('supabase/migrations/2027-02-12-madhouse-member-self-service-activation-invitations.sql','1e50ca29a135082b605dfd2f6f130c0dcc50eed2b37932057169c028e148fb6c','ROLLOUT'),
  ('supabase/migrations/2027-02-13-member-access-and-coach-search-acceptance.sql','063467f76bdeb9591548be1f1c5abc1fa77c96db9f6c321733c9f6b78cae182f','BASELINE'),
  ('supabase/migrations/2027-02-20-madhouse-apparel-paid-order-classification.sql','45c50dc6170f8088d1b74fbb74f6457080260aa1f6fe0991d53f24604deb7e54','BASELINE'),
  ('supabase/migrations/2027-02-21-madhouse-apparel-email-outbox-retries.sql','0cae77bd7bfde83fb22c68f71d0d58c6ebaf4ce89524b8862f9f2aa2661c7aff','BASELINE'),
  ('supabase/migrations/2027-02-24-gocardless-external-arrangement-reconciliation.sql','06e53b8cbee1212acba388d83fb124b948e056bdbf7e6dc30cf19bb7fe41796e','BASELINE'),
  ('supabase/migrations/2027-02-25-stripe-join-customer-reuse.sql','07e82e717e747a8d9ad0df6a95d65fcec675650d3e627dfa1a336fe408672839','BASELINE'),
  ('supabase/migrations/2027-02-28-gocardless-financial-reconciliation-workflow.sql','55291c96574116a610a283af93c4b9c859dce379000b1fe90948d88b105b3844','BASELINE'),
  ('supabase/migrations/2027-03-02-gocardless-provider-customer-identity-links.sql','0a4b189a6cdafe0fed942497867ba634aac36774db7f84e5e2f00981c08ecfe0','BASELINE'),
  ('supabase/migrations/2026-12-02-club-customer-orders-workflow.sql','4bea8a9e9bf832534bd9a2b3952ad858e578294748c971c3bad6735ec3454a89','CANDIDATE'),
  ('supabase/migrations/2026-12-02-gocardless-financial-import-read-grants.sql','9eb233559cad73772c93829c100a8525d3657236dbb5729e0b1f87ca33895141','CANDIDATE'),
  ('supabase/migrations/2026-12-03-gocardless-finance-reporting-dates.sql','232cb7aab0acb7ea4de7a71600c1365559536f518553a47d91b003e5d05fc3c3','CANDIDATE'),
  ('supabase/migrations/2026-12-03-madhouse-finance-provider-read-grants.sql','0abde262908b3b066416dbfcf6cbff6a55c08c8bf7b2797336214a6dfe4459b6','CANDIDATE'),
  ('supabase/migrations/2026-12-04-madhouse-recurring-schedule-handover.sql','7aee08ae572e02ca0cd7b4af6aa3028692d171f75d6d2728e2a075afed8b354b','CANDIDATE'),
  ('supabase/migrations/2026-12-05-madhouse-collection-submission-safety.sql','2cbd0913708935eae39c04252451c223784f2119201760cb5f406cd47c706fb7','CANDIDATE'),
  ('supabase/migrations/2026-12-10-club-till-close-and-service-refunds.sql','bd55a2ce568fc73c1a6f7d40dc8c4e246a6609375a05df21d609f6e90494811b','CANDIDATE'),
  ('supabase/migrations/2026-12-11-club-pos-line-refunds.sql','5bdcf405392811c4ab53fc8f60bd1bbe1a5c90a89950a3054abb8529cbb72aac','CANDIDATE'),
  ('supabase/migrations/2026-12-14-madhouse-pass-confirmation-venues.sql','90a43021edbbe8424cbb954ce9be7e3bc21cfd333ac03f87f0ce016ba33518c3','CANDIDATE'),
  ('supabase/migrations/2026-12-14-madhouse-health-screening-documents.sql','37c2582e215369918add34608423295b99dd1923abda623c4f9782f4060de49b','CANDIDATE'),
  ('supabase/migrations/2026-12-15-madhouse-balance-card-split.sql','8370dab5c80602dadbad993ffa71fc3e7286147bcc379fdf053827a946ca2904','CANDIDATE'),
  ('supabase/migrations/2026-11-13-club-finance-revenue-breakdowns.sql','c33e0a275e5d539a9fc27f9d75c34c42cefa83b26ea9eba92a50137dbb39722a','CANDIDATE'),
  ('supabase/migrations/2026-11-13-club-glow-finance-report-rpc.sql','201736f84475b9f57d330033f728224fb75ececbbac6dc1654aaba75477a3d93','CANDIDATE'),
  ('supabase/migrations/2026-11-13-club-finance-member-counts-rpc.sql','40de399f0b96be10aaa479ae8627a39dec15c29033405a0fefc9a96589c45a81','CANDIDATE'),
  ('supabase/migrations/2027-03-03-stripe-provider-financial-history.sql','c3f91aa27203e075c7c65472faacb1b7cbdcadbf53bf597e2625aac000bd2139','CANDIDATE'),
  ('supabase/migrations/2027-03-04-stripe-financial-history-deduplication-safety.sql','31bfc710e04a734073bbd4fab9be28d8a00d1b84394796bb97a946371c74e3b7','CANDIDATE'),
  ('supabase/migrations/2027-03-05-provider-customer-identity-duplicates.sql','f31e286c99d9ae4d419545514345088e480559bd681766c3fee3e391de5186e7','CANDIDATE'),
  ('supabase/migrations/2027-03-07-stripe-identity-constraint-correction.sql','e97130879236f6c54f8b1ee5f59694ccc02f36132a79d9dfa145c70a9e852c62','CANDIDATE'),
  ('supabase/migrations/2027-03-08-member-stripe-payment-history.sql','c3f25085cd3edb68bf63851299aed591ae4ea89952b8a3d60cea36c43456cc9c','CANDIDATE'),
  ('supabase/migrations/2027-03-09-stripe-dispute-import-and-commerce-classification.sql','3a5916ceea45352f2a365e5136f21a7843ac95fa3134e995d0f10d55a6ca6ca0','CANDIDATE'),
  ('supabase/migrations/2027-03-10-commerce-reporting-category-history-and-stripe-recovery.sql','732ececfaa0c5cc8bd7fa61db037095bded2b59f0e157c41b5d3042f3d711bfc','CANDIDATE'),
  ('supabase/migrations/2027-03-03-madhouse-finance-reporting-rpcs.sql','dbfd5fe9103f5acd629379aa3e16fe8b70ad7890b6643bcd027a65e0d140fd23','CANDIDATE'),
  ('supabase/migrations/2027-03-12-existing-member-stripe-payment-workflows.sql','9fec86a8e942094fcb52b78ec02e4808fc5c0348ee16b847741d2500a3c259cc','ROLLOUT'),
  ('supabase/migrations/2027-03-26-production-existing-member-stripe-payment-management.sql','c685e2fe260a0b61192a3944760d233959560cf058747a13a36522dd3679d4fa','ROLLOUT'),
  ('supabase/migrations/2027-03-16-club-memberships-manage-role-capability.sql','203e33efe4881b09e908f54b11a4ebeaf7a9edcb37aad775efa078dc5863342e','ROLLOUT'),
  ('supabase/migrations/2027-03-17-membership-management-detail-installed-schema-compat.sql','0ad7bf4a3fad499367b2980ae4b46c8c9e70b77365ed26959e4bf69591f2b916','ROLLOUT'),
  ('supabase/migrations/2027-03-18-customer-profile-details-installed-schema-compat.sql','dcb9af595be9f2cb1c9e8f189e33a9a31bc3f14abfe68183d78a5a8f74d3efa4','ROLLOUT'),
  ('supabase/migrations/2027-03-18-membership-management-detail-occurrence-alias.sql','3b9902d8c6a43e358f50bbabd5bc7159f48aa60e0d5ac0cd06f095b475ca328f','ROLLOUT'),
  ('supabase/migrations/2027-03-20-member-self-service-identity-resolution.sql','11a399bbcff01c2597a0e7cdf63922cac250cd24f3d75e258f3071b850d5e593','ROLLOUT'),
  ('supabase/migrations/2027-03-21-member-identity-authorization-order.sql','0082ce4199c2701626a2c53ebf8a3e041e29781f8a403d65ab5ae4ef295c837e','ROLLOUT'),
  ('supabase/migrations/2027-03-22-member-venue-access-status.sql','7012f563a6f1cb00a0636e65f919242eccc579747cba7ce01b8a8702b6132b2a','ROLLOUT'),
  ('supabase/migrations/2027-03-13-glow-zone-stripe-customer-purchases.sql','cf456fa3333cdf6a13b0783bf44130313c854e2566a5eb43f81c4c1bc70fa84c','GATED_JOINING'),
  ('supabase/migrations/2027-03-24-production-madhouse-joining-stripe-finance.sql','770e39329cb104493a26de0929e6bc4c044e20dbcbacbf6e16b776e5001639d0','GATED_JOINING'),
  ('supabase/migrations/2027-03-25-production-madhouse-membership-agreement-acceptance.sql','b19b1cef13f60082799a44e23163f2d52d114e3111a508ac78028cdde711ec6b','GATED_JOINING'),
  ('supabase/migrations/2027-03-27-production-madhouse-join-agreement-email-snapshots.sql','cdb4eace0f83ae5d57d3c6a3f3e8ea08979b968086563f9357a2b94334d02f71','GATED_JOINING'),
  ('supabase/migrations/2027-03-28-production-madhouse-annual-terms-integrity.sql','ef71f28a7e5770e18affd9f8013629e4c82574df480bc202e56d7e32650ef686','GATED_JOINING')
)
select e.release_role, e.migration_name, e.expected_checksum,
       m.checksum as installed_checksum, m.source, m.applied_at,
       case when m.migration_name is null and e.release_role='APPLIED_CONFIRMED' then 'CONFIRMED_APPLIED_ROW_MISSING_STOP'
            when m.migration_name is null and e.release_role='BASELINE' then 'BASELINE_MISSING_STOP'
            when m.migration_name is null then 'ABSENT_REVIEW_DEPENDENCIES_AND_APPROVAL'
            when lower(m.checksum) <> e.expected_checksum then 'CHECKSUM_MISMATCH_STOP'
            when e.release_role='APPLIED_CONFIRMED' then 'MATCH_OPERATOR_CONFIRMED_APPLIED'
            else 'MATCH' end as comparison_status
from expected e left join public.r12_schema_migrations m using (migration_name)
order by case e.release_role when 'APPLIED_CONFIRMED' then 1 when 'BASELINE' then 2 when 'ROLLOUT' then 3 when 'CANDIDATE' then 4 else 5 end, e.migration_name;

rollback;
```

## Rollout gate classification

- **Software release with controls held:** safe only after the Production ledger comparison has no baseline/checksum stops and the deployment diff has been reviewed. Existing member activation can be deployed while its email worker gate is off; the member eligibility flow does not auto-send. Keep Stripe recurring collection initiation disabled. Keep public joining disabled. Keep physical access devices inactive.
- **Monday existing-member rollout:** requires the `ROLLOUT` rows to match the candidate checksums (or separately reviewed missing migrations to be applied), eligible identities/credentials, verified Madhouse sender delivery, correct invitation link destination, and Peter’s explicit approval of both recipient list and email content. No invitation has been sent or approved by this work.
- **Public joining:** `GATED_JOINING` remains off until Keenan’s approved membership terms and remaining privacy/controller details are supplied and reviewed. Configure `MADHOUSE_MEMBERSHIP_TERMS_VERSION`, `MADHOUSE_MEMBERSHIP_TERMS_URL`, `MADHOUSE_MEMBERSHIP_TERMS_CONTENT` (the complete exact text shown for acceptance), and `MADHOUSE_PRIVACY_NOTICE_URL`; verify the published agreement URL serves the same approved version/content. The acceptance record stores the SHA-256 of the displayed content and an immutable snapshot for welcome email delivery. The test agreement is not publishable.
- **Collection handover:** do not enable R12 recurring collection initiation. Club Manager remains authoritative until the separately planned early-January handover and explicit approval.
- **Doors:** keep all physical doors inactive. Rotherham may be considered only after at least seven full days from actual Member rollout and safety/resilience acceptance; Carlton installation remains out of scope.

## Current integration and post-deployment checks

- The consolidated candidate must include the invitation copy correction `c638dd1e1351791ff9c2e99c96aef4b4c6fa5c02` and the Stripe identity bulk workflow `d9daa60f04cbd510692136df69ff65363078fdd4` (or their descendants). Do not integrate `bc4ea1458914046d6efdb85d3857bb2980d130d1`; its replacement is pending.
- The March 28 payment correction is represented by the independent `2027-03-28-production-madhouse-annual-terms-integrity.sql` migration with checksum `ef71f28a7e5770e18affd9f8013629e4c82574df480bc202e56d7e32650ef686`. It verifies the already-installed Production function definitions and makes no function or trigger changes; the companion transaction registers it only after the March 24/26 checksums and all corrected definitions pass. The published payment commit `ccf435ebaaaae80afeca260f8c1e6a6c06b193c9` is not merged verbatim because its INSERT-position and annual-message checks are incompatible with the corrected Production definitions.
- Before first Production use of bulk approval, run `supabase/diagnostics/2026-12-13-stripe-bulk-approval-prerequisites-readonly.sql`. The exact `club_link_verified_stripe_customer(uuid,uuid,text,text,uuid,text,text)` RPC and `club_provider_customer_identity_links` table are runtime prerequisites. If they are absent or the function/grants differ, stop; do not infer installation from the release manifest. No additional SQL is needed if this read-only check confirms them.
- Bulk customer identity reconciliation is independent of `MADHOUSE_PUBLIC_JOINING_ENABLED`, `R12_MADHOUSE_MEMBER_INVITATIONS_ENABLED`, `R12_MEMBER_ACTIVATION_EMAILS_ENABLED`, `R12_GOCARDLESS_COLLECTIONS_ENABLED`, and the existing-member collection handover. Keep each at its current disabled/unset state. It requires manager authorization, current GET-only reads from both configured Stripe merchant accounts, and the existing audited service-role RPC.

After the reviewed release is deployed (no action here authorizes deployment), use this acceptance order:

1. Confirm the deployed commit and the bulk-approval prerequisite query result; verify each merchant's customer directory is complete and correctly account-bound.
2. In Club, preview and select eligible Franchise matches, record the manager evidence/reason, approve all selected, and verify batch progress, partial failures/retries, identity links, and transaction customer associations. Repeat for Products & Services. Confirm no membership, subscription, charge, or access record was created by identity linking.
3. Open the member invitation preview only; verify eligibility, secure activation links, approved subject/sender, and stable `https://app.r12.live` destination. Do not queue or send invitations before Peter approves the exact recipients and content.
4. Send one fixed-recipient SMTP verification only after explicit approval. Confirm delivery and From/Reply-to identity before changing sender verification state.
5. Activate one already eligible existing-member account using the normal approved activation flow; verify the existing membership and venue credentials remain intact and no new payment is required. Do not start legacy collection migration.
6. Treat public joining as a separate, still-gated acceptance after Keenan's approved terms and privacy requirements are published and configured. Test only under the separately authorized Production joining window; do not enable it as part of this rollout.

## Exact Production configuration for the existing-member rollout

The existing dedicated Madhouse SpaceMail profile is already present in Production Vercel metadata (`MADHOUSE_APPAREL_SMTP_*`); do not create another provider profile. The known non-secret profile values are `MADHOUSE_APPAREL_SMTP_HOST=mail.spacemail.com`, `MADHOUSE_APPAREL_SMTP_PORT=465`, and `MADHOUSE_APPAREL_SMTP_SECURE=true`. Keep its existing username/password secret values in Vercel. The R12 SpaceMail profile (`SMTP_*`) is also already present and should remain unchanged.

The Production environment-variable listing previously inspected did not include these required explicit selector/sender values; verify or set them in the existing Madhouse Vercel project before an authorised delivery test:

- `R12_EMAIL_PROVIDER=smtp`
- `MADHOUSE_APPAREL_EMAIL_FROM=contact@madhousegym.online`
- `MADHOUSE_APPAREL_EMAIL_FROM_NAME=Madhouse Gym`
- `R12_APP_BASE_URL=https://app.r12.live` (stable activation destination; verify current value)
- `MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED=false` until an authorised, fixed-recipient delivery is received and verified
- `R12_MEMBER_ACTIVATION_EMAILS_ENABLED=false` until Peter explicitly approves the exact recipient list and message content

No secret values or recipient addresses belong in this manifest. Do not set the Production public-joining flag or test-recipient allowlist. Keep `R12_GOCARDLESS_COLLECTIONS_ENABLED` false/unset and verify its effective value before release; do not start recurring collections. The notification code routes Madhouse member invitations through the dedicated apparel sender and fixes From and Reply-to to `contact@madhousegym.online` / `Madhouse Gym`.

## Controlled OTP acceptance adjunct (not part of the consolidated release)

`supabase/migrations/2026-12-14-production-madhouse-controlled-acceptance.sql` is a separate, **not yet applied** operator-acceptance migration. SHA-256: `f835851432c950ef967e855e1c9c8c7a456dbc06d419c570a5ef24c18fc5e286`. It creates synthetic-record flags and an exact two-address allowlist for `testing@r12.live` and `testing2@r12.live`; `testing3@r12.live` is not included. Database acceptance is disabled by default and expires unless an operator explicitly opens a bounded window. Synthetic records are excluded from member/finance summaries, access projections, and credential creation, and blocked from entitlements, physical credentials, billing arrangements, obligations, payments, and existing-member Stripe flows. While open, the invitation preview shows only those two marked records. Already-issued test invitation delivery/redemption remains valid after the bounded queueing window closes. Unrestricted invitation delivery and public joining remain separate gates. Do not apply this adjunct as part of the consolidated Production release without Peter’s separate go-ahead.

## Prior manifest disposition

- This file and `2026-12-13-consolidated-production-migration-ledger-readonly.sql` are the sole Production migration authority for this candidate.
- The December 2 and December 3 Madhouse manifests are historical superseded lists; neither should be run as a bundle.
- The Stripe hotfix manifest is updated as a deployed record only; the two event-classification migrations are marked confirmed applied here and must not be reapplied.
- The deployed `ba9fc260` Products & Services webhook behavior is preserved: valid signed Connect events without an R12 attempt are durably classified; Glow Zone purchases are resolved first against the environment-selected organisation and credited only through its verified purchase RPC; malformed R12 attempt references remain on fail-closed Commerce validation. Release candidate tests cover the external-origin decision; the deployed and candidate route branches also retain merchant/mode/signature checks.
- The historical `2027-03-18-madhouse-canonical-replay-reconciliation.sql` contains a Launch Testing fixture-specific obligation deletion and is excluded from Production execution. Its replay correction, plus the reviewed joining rowtype, tenant-scoped Stripe reconciliation, audit-context, and initial-period fixes, are consolidated into `2027-03-24-production-madhouse-joining-stripe-finance.sql` under that file's independent checksum. The original 2027-03-14 through 2027-03-17 source migrations are not separately registered because their effects are integrated into this successor definition. The 2027-03-20 agreement source omitted the join-request `terms_accepted_at` column found absent in Production diagnostics; the complete corrected definition is carried by `2027-03-25-production-madhouse-membership-agreement-acceptance.sql`, and the original source is not separately registered. The 2027-03-18 existing-member payment-management source includes a Launch Testing-only synthetic handover path; Production uses `2027-03-26-production-existing-member-stripe-payment-management.sql`, which removes that helper and requires recorded external cutoff evidence and R12 collection ownership.
- `2027-03-launch-testing-migration-ledger-readonly.sql` and `2027-03-madhouse-integrated-preview-acceptance.md` are Launch Testing Preview only and must not be used for Production.
- Once Peter supplies the comparison result, review only absent rows. Produce an exact ordered apply plan for genuinely missing, approved migrations; do not execute migrations from this document.
