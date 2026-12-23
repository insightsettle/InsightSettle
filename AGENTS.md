<!-- LOVABLE:BEGIN -->

> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

<!-- LOVABLE:END -->

## Architecture decisions
- Finance Center is an additive sandbox operational read model with immutable metadata approvals/imports; it reuses existing staff capabilities and money workflows, never treats report matching as provider confirmation or credentials as live activation.
- Finance Center aggregates numeric-string transaction amounts in exact currency minor units; existing pricing stays authoritative and displayed summaries explicitly cover only the current page until full-period database aggregates can be applied.
- Invoice PDF tools are project dependencies dynamically imported only by the download handler, preserving fixed A4 rendering without runtime CDN scripts.
- Staff operational interventions use service-only audited RPCs after the shared staff guard; legacy controls call the same RPCs so audit and dispute restrictions cannot be bypassed.
- Auction fee settings feed only new auction quotes through a pure auction adapter; accepted splits change only before funding with new term versions, preserving prior snapshots and consumed quotes.
- Account state is serialized with deal creation and funding through profile-row locks; funding checks account state, freeze and deadline before consuming a quote, while suspended sign-in and confirmation of previously reserved provider payments remain available.
- Milestone editor convenience allocation and retention opt-in serialization live in a browser-safe form helper; server validation and financial allocation stay authoritative and unchanged.
- Mobile party labels use a browser-independent Dart role table and localized placeholder expansion; screens retain buyer/seller identifiers and existing action rules so copy cannot change authorization or pricing.
- Homepage contact requests use a dedicated validated public server function and a fixed-recipient managed email template; no contact queue or email tables are created, preventing arbitrary-recipient sending.
- Positive currency inputs share moneyInputStep for minimum and step so native validation uses an aligned minor-unit base.
- Auction shipping and delivery reuse goods party actions with server-authorized organiser shipping access; buyer acceptance reuses the existing split-release branch, and shared completion controls serve both auction surfaces.
- Staff business and demo payout verification reuse the existing staff guard and append explicit actor/time audit records; live payout verification cannot substitute a simulated provider check.
- Staff auction tabs use the shared staff guard and paginated read-only projections; authenticity copy maps to the existing quality-issue dispute flow so decision and payment logic remain unchanged.
- Auction client screens reuse existing winner, invite, decline, quote and funding actions; authenticated CRUD remains RLS/trigger-governed, supplemental read adapters authorize lot access before projecting metadata, and owner screens are read-only so presentation cannot alter settlement rules.
- Auction inspection countdowns derive display eligibility from deal status, not a retained deadline alone, so closed deals cannot appear to have active inspection without changing stored deadlines or release rules.

- Auction invariants live in database triggers with auction/lot row locks and immutable funding reservations; tests execute the migration in isolated PostgreSQL-compatible PGlite so writes cannot bypass bidder, split or deadline guards.
- Auction offers, expiry/decline advancement, invite claims and quote/funding reservations are service-only atomic database functions locking auction then lot then deal; deadline races use independent PostgreSQL sessions, and the existing managed callback runs the deadline sweep without adding a schedule.
- Auction payouts are created atomically by the service-only create_auction_release database function; settlement confirms immutable owner/organiser legs independently and writes direct payable ledger accounts, while ordinary deal settlement remains unchanged.

- All displayed language state is owned by the shared locale provider; this keeps English/Arabic selection and document direction consistent across public, customer, and staff views.
- All fee, VAT, FX pay-in and ledger figures come from src/lib/fees.ts via src/lib/pricing.server.ts and are locked in fx_quotes.breakdown at funding; screens only display server results so quote, invoice, release and ledger always agree.
- Parties never write deals directly (no party UPDATE policy + enforce_deal_transition trigger); every party step is a server function in src/lib/deal-party.functions.ts that checks side and status.
- Dispute releases are identified by their decision key and recomputed from locked pricing plus that decision, never from a net transaction amount; this prevents confirmation from paying the whole deal or charging fees twice.

- Authenticated client chrome is owned by the pathless client layout and shared AppShell; SiteShell omits public chrome there, while ConsoleShell supplies staff navigation to AppShell, keeping all routes and actions unchanged.
- Client layout helpers in DealPresentation and deal-display are presentation-only; they reuse server pricing and existing action eligibility without authorizing mutations or calculating new charges.
- Legacy milestone event labels are classified from matching payment records only in presentation, and explicit bilingual event text bypasses DOM translation so asynchronous record loading cannot restore obsolete labels.

- Staff overview reads are paginated and guarded by the existing staff authorization; reconciliation must mark provider balance unverified without an independent provider statement, never infer a match from internal ledger data.
- The staff status control routes cancellation to the existing staff cancel action; other statuses retain the existing setter so financial and permission checks remain server-owned.
- Public pricing shares one display component and reuses loadPricingInputs/dealFee/splitFee via a validated read-only server function; anonymous pricing reads respect existing RLS and show unavailable rather than fallback or bypass blocked access.

- Customer layouts wait for existing staff-access resolution and redirect staff to the console before mounting customer children, preventing onboarding flashes and customer phone tabs.
- Restored financial breakdowns and milestone schedules remain uncollapsed; phone milestone rows reflow within the same panel so controls use unchanged server actions and pricing.

- Authentication pages use AuthShell, separate from public/customer chrome, with the shared locale provider so recovery screens stay branded and bilingual for signed-out and recovery sessions.

- Auth follow-up pages use un-nested route IDs while preserving /auth/* URLs; the sign-in page is content, not a layout, so its redirect must not swallow recovery and confirmation pages.
- Multi-provider routing is sandbox metadata: one provider per deal for both legs, chosen before funding, recorded on quote and locked on the deal by triggers; price book/rules/mode change only through approved finance_records proposals and `routing_mode=simulated_only` keeps legacy pricing.
- Provider credentials are AES-GCM encrypted server-side into a service-only table and exposed only as last-4 masks; adapters live one file per provider under src/lib/finance/adapters and stubs never report success.
- Deal funding rules live in src/lib/deal-funding.server.ts; a connected sandbox card provider (src/lib/finance/moyasar*.ts) never funds a deal itself: its payment is re-fetched and verified server-side, stored only in service-only tables, then passed to the same funding function the simulation uses, so money rules stay in one place and customers never see provider data.
- Route selection normalizes party countries to codes inside resolveRoute, because profiles may store a country name; without it no rule matches and every payment method is refused.
- Every four-eyes approval (finance_records approvals and dispute decisions) calls assertIndependentApprover server-side: the approver's access must be 24 hours older than the proposal and no grant in its chain (the approver's whole history in any period, then their granters; audit_roles trigger rows and STAFF_LEVEL rows, up to 10 levels) may come from the proposer, and the approver may not appear in the proposer's chain walked the same way; the proposer's access must have been 24 hours old at proposal time; incomplete or self-only history fails closed. user_roles is written only by the server through staff_set_level, which writes roles and the STAFF_LEVEL audit row in one transaction and refuses own-level changes and no-op re-saves.
- A server-verified sandbox card payment funds through fundDealCore with providerVerified and the provider's created_at (quote expiry is judged at payment time), is confirmed with neutral CARD-TEST references and "test mode" wording instead of the simulation, and only a minimised payment object is stored.
- Staff two-step verification is enforced on the server (requireStaffAccess refuses sessions whose verified JWT aal is not aal2) and in the database (RESTRICTIVE staff_requires_aal2 policy on every RLS table and storage.objects; new tables call apply_staff_aal2_policy); MfaGate is presentation only. Factor resets (own request, admin- or support-proposed) are approved by an admin who is neither proposer nor target, revoke the target's sessions and are audited. Break-glass: STAFF_MFA_REQUIRED=off plus platform_settings.staff_mfa_break_glass_until.
- AML: screening providers implement ScreeningProvider (local lists connected; external vendor stub never trusted); only a strong match (same DOB, or corroborated by the nationality CODE or a 3+ token same-script name in the same order; residence is never nationality) opens one case with holds_money; a confirmed match on a seller/beneficiary can get a four-eyes refund_only exit scoped to the deals listed at the decision (never for a matched buyer), and no automatic release (no actor or -RELEASE-AUTO, incl. milestone and retention jobs) pays a deal with a held or confirmed-match party; weaker ones become screening_review alerts; decided matches are keyed by list + listed name + screened name; and money steps are refused both by amlMoneyGate and by the guard_money_during_aml_hold trigger; case decisions happen only inside aml_case_propose/aml_case_decide (four-eyes). Insight prepares case files "for review by the compliance officer" and never files reports.
- Monitoring thresholds, the customer release step-up amount and record_retention_years change only through an approved compliance_settings_proposal; retained records (deal, ledger, KYC, profile, payout, audit, AML) are protected from DELETE/TRUNCATE by guard_record_retention for 10+ years after the relationship ends.

- Security review (Dec 2026): buyer release, unfunded-deal cancellation (one function, aml_cancel_pending_deal, with the AML refund freeze) and the automatic release are locked database calls with unique indexes; cancelled/refunded deals are final and no whole-deal release is accepted while a refund covers the funding (dispute splits excepted) (one whole-deal release, one ledger posting per transaction/account/currency); automatic release needs delivery evidence (tracking with the shipment or a seller proof-of-delivery upload), so a seller's word alone never pays out.
- Business status, identity and KYC records are server-only after the security review: account_type is set when staff approve KYB, verified identity fields change only after a re-verification request, KYC rows and reviews go through server functions, and "verified business" means verified KYC plus approved KYB.
- Audit rows take the actor from auth.uid() or, on service-role requests only, the x-insight-actor header sent by actorAdminClient (requireStaffAccess returns it); audit, ledger, invoice and finance tables are append-only and audit copies mask ID numbers and IBANs.
- Fee waivers and connected-provider settlement confirmations are finance_records proposals applied only after an independent approval; party-triggered notices use fixed templates with a labelled quote, and AI endpoints are bound to the caller's deal with a per-user quota.
- The home-screen web app is temporary until the native iOS app: a manifest with no service worker (nothing cached), and an install popup whose show/snooze/dismiss rules live in the pure src/lib/install-app.ts with per-user localStorage state. It mounts only in the customer shell (never console, payment, KYC, auth or MFA screens) and changes no server data.
