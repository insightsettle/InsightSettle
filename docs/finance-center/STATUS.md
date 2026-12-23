# Finance Center status — 26 October 2026

## Delivered in this run
| Area | Status | Boundaries |
|---|---|---|
| Architecture inspection | Implemented | See ARCHITECTURE.md; existing staff model, tables, callbacks and pricing inspected. |
| Provider registry/capability matrix | Implemented as candidate catalogue | AFS, Tap, lite, Geidea are NOT CONNECTED; commercial evidence is not API verification. Only existing `manual` simulation is executable. |
| Sandbox adapter contract | Implemented | Status retrieval returns internal simulated status, explicitly not provider-authoritative. Unsupported capture/void, live refunds/payouts/escrow remain disabled. |
| Normalized transactions | Implemented | `finance_transactions` projects existing rows with PostgreSQL numeric amounts/fees as strings; no transaction or ledger rewritten. Existing rows are treated as sandbox per founder environment facts. |
| Console overview/register/detail | Implemented, authenticated UI unverified | Filters, page-based currency totals, paginated register, source-linked deal history/invoices/ledger/audit, source-status refresh. Current-page totals are explicitly labelled; not full-period KPIs or bank balances. |
| Refund/dispute queue | Implemented read/link layer | Internal disputes and current transaction-page refunds; actions link to existing two-person controls. No external chargeback APIs. |
| Reconciliation | Implemented/tested pure matching and controlled server persistence | CSV template up to 200 rows/100 KB; retained original controlled columns, exact amounts, duplicate/missing/ambiguous/currency/status/fee exceptions; evidence/reason-required review does not settle money. Split/partial settlement and fees need manual review. |
| Routing | Implemented simulation only | Country/currency/method/amount gates; unknown/succeeded previous outcome blocks retries; versioned proposals, load latest approved version, propose older configuration as a new revision for rollback. Customer payment routing unchanged. Approved provider disable enforced server-side in simulation. No automatic multi-provider failover. |
| Maker-checker and audit | Implemented; PGlite integration tested | Two distinct admins approve configuration metadata. Per-actor idempotency keys, payload-conflict checks, advisory/request locks, unique approval index, existing staff audit RPC. Existing financial approvals unchanged. |
| CSV export | Implemented | Transactions export max 5,000 selected-period rows, audited with reason; existing formula-safe CSV helper. Reconciliation-results download is local and not separately audited. |
| Monitoring | Implemented limited source view | Simulated pending/failed current-page operations. External availability, API latency, webhook health, synchronization, real balances/settlements and credential expiry unavailable; no fabricated metrics or jobs. |

## Actual verification
- New pure/contract tests: **25 passed** in `finance-center.test.ts` (precision, candidates, capability gates, no live mode, safe retry, amount limits, exact matching, duplicate and fee exceptions).
- New isolated PostgreSQL-compatible integration tests: **4 passed** in `finance-records.test.ts` using the actual new migration's record/RPC SQL. Covers idempotent replay/conflict, separate approver, duplicate approval refusal, viewer denial, live proposal denial and append-only service privileges. These are NOT provider sandbox tests.
- Full Vitest suite: **190 passed, 10 skipped**, 33 passing files, one skipped file. Skips are existing independent database-race tests. Existing fee/payment-method/settlement/milestone/auction regressions pass.
- Automatic build/typecheck latest verification: **build OK**, 26 October 2026 22:53:29 UTC. No manual build was invoked (managed verification).
- Live localhost browser attempted existing fictional `admin@insightsettle.com` login; it stayed on `/auth` and `/console/finance` redirected to sign-in. No runtime page errors appeared in that signed-out check. Managed `--self` session had no matching requesting-user account; explicit admin session mint was unavailable without approval. Therefore authenticated UI, 375px/1280px layout, uploads, approvals and export E2E **are not verified**. No bypass, forged role, impersonation or account changes were used.
- New normalized view existence verified through hosted database metadata. No demo reset, transaction creation, money actions or old-row updates/deletes performed in this run.

## Migration blocker
The first additive migration applied successfully as tool-generated `0026_finance_operational_center.sql`. Existing journal numbering trails filenames through 0029. A second planned migration for full-period exact SQL totals and ledger/invoice numeric-string projections failed before execution: newly generated 0026 snapshot collides with pre-existing 0027 snapshot parent. The snapshots are managed/read-only; no historical files were edited. The second migration was not applied, and application code does not depend on it.

Until managed migration history is repaired, overview totals remain **page-only**, and detail ledger/invoice numbers arrive through existing numeric JSON projections. Decimal.js prevents additional binary arithmetic in the detail display but cannot recover precision already lost by an existing numeric transport. The normalized transaction amount/fee view is exact. Full numeric-string accounting projections are an explicit remaining requirement, not declared complete.

## Environment variables and credentials
- No new variables or provider credentials required for delivered sandbox features.
- Existing managed browser/server auth settings and bearer middleware remain unchanged.
- `STRIPE_SECRET_KEY`, if present, no longer implicitly marks a provider connected. Credential presence alone cannot activate any live flow.
- Live payments/refunds/payouts/real-provider escrow gates are false in `finance/providers.ts`; changing secrets cannot enable them.
- Future private provider credentials must be added via Project Settings → Secrets only after official integration specifications and approval. Never enter credentials in registry forms or uploads. No invented provider URLs, signatures, SDK calls or credential rotation mechanisms are supplied.

## Sandbox test instructions
1. Sign in with an eligible existing staff account; open `/console/finance` using the existing Finance navigation.
2. Review page/period/currency labels and unavailable bank/provider balances. Search an existing populated transaction and open its detail; compare source invoices and ledger.
3. Propose a sandbox provider or routing setting with a reason; another admin approves. The proposer cannot approve their own request. Load approved rule and simulate a candidate/unknown previous outcome; it must block and never execute payment.
4. Download reconciliation template. Use fictional reference rows only. Upload one known exact reference, a duplicate, a mismatch and an unknown reference. Confirm immutable exception outcomes; add evidence and reason for manual review. Fee-bearing rows remain exceptions until verified evidence exists.
5. Export a bounded period with a reason and verify the existing audit log. Viewer/support users must be refused finance mutations server-side.
6. Do not reset or change completed deals to manufacture test data. Use existing fictional records or separately approved test fixtures.

## Remaining and blocked
- Authenticated E2E + bilingual phone/desktop visual verification: needs a usable demo sign-in or approved staff preview session.
- Full-period source totals, exact ledger/invoice transport, richer liabilities/settlement reports: blocked by managed migration snapshot collision.
- Persisted arbitrary-provider creation, per-capability overrides, connection tests/rotation, production configuration: deferred; no official documentation/credentials or live authorization. Current candidate set is intentionally fixed.
- Durable provider event queue, signed webhooks/replay/order recovery, safe synchronization retries: pending verified adapter specifications. Existing simulated callback untouched.
- New financial executors, provider-confirmed refunds/capture/void/payouts, automatic routing/failover, configurable money thresholds: not implemented; existing workflows/approvals remain the only routes.
- Provider/bank reconciliation authenticity, automated statement fetches, splits/fees/batch settlement matching, automated alerts: pending data access/specifications and expanded additive schema.
- Live escrow/custody: pending licensed partner, eligibility and regulatory/legal approval; disabled. This delivery does not establish production readiness.

Nothing published. Public header/site and `mobile/` unchanged.
## Multi-provider routing (27 Oct 2026)

### Business rule enforced in code
**One deal = one provider, from pay-in to payout.** The route is chosen once per deal, before funding, and must satisfy both legs (payer country, pay-in currency, payment method AND payee country, payout currency) with the same provider. Legs are never split; if no single provider serves both, there is no route.
- `fx_quotes.route_provider / route_rule_version / route_reasons` record the route on every new quote.
- Trigger `deal_transactions_route_lock` copies the quote's route onto `deals.route_*` at the first funding.
- Trigger `deals_route_lock` refuses any later change of a deal's provider or rule version; trigger `fx_quotes_route_guard` refuses a quote whose provider differs from the deal's locked provider. Milestones, retention, refunds and auction split payouts therefore stay with that provider.
- Deals funded before routing existed are treated as locked to the simulated provider.
- `platform_settings.cross_provider_settlement` exists as a future flag; a CHECK constraint keeps it `false` (pending approval).

### What works (sandbox)
| Item | Status |
|---|---|
| Versioned price book (`src/lib/finance/price-book.ts`) | Seed rows for lite (verbal), Geidea (written), Tap (reference, bank transfer not offered), AFS (awaiting quote), simulated provider (former `PROVIDER_COST`). Edits = `price_book_proposal` records, approved by a second admin; append-only. |
| Routing table | Seed rules R1–R5 (lite mada; cheapest card; lite bank transfer; AFS outside SA/SAR; simulated fallback). Enable/disable and roll back are new `routing_table_proposal` revisions. |
| Eligibility | Pay-in method/country/currency, payout corridor, max holding days (lite mada 14), max per payment, capability not unavailable. Unverified candidates are flagged "unverified · sandbox only". |
| `checkMethod` (D-66) | Optional routed provider cost; no route ⇒ method not offered with the existing reason text. Customer fee, caps and texts unchanged; provider names never shown to customers. |
| `routing_mode` | `simulated_only` (default, unchanged behaviour) or `price_book_sandbox`; switched only through an approved `routing_mode_proposal`. Public pricing page always uses the simulated behaviour. |
| Console `/console/finance/multi-provider` | Mode, pending proposals with second-admin approval, price book editor, routing table, simulator with the six founder cases, coverage matrix. |

Holding days = inspection days + defects-liability days when retention is held (no delivery period column exists yet; simulator accepts any number).

### Founder test cases (seed configuration, tested)
| Case | Route | Cost / margin |
|---|---|---|
| SAR 2,000 mada SA→SA | lite (R1) | SAR 17 · 1.65% — offered |
| SAR 20,000 credit card SA→SA | lite, cheapest (R2) | SAR 450 · 0.25% — **not offered** (below 0.5%) |
| SAR 550,000 bank transfer SA→SA | lite (R3) | SAR 0 · fee capped SAR 13,125 (2.39%) |
| SAR 20,000 mada, 30 days | not lite (hold 14) → simulated fallback | — |
| BHD 55,000 bank transfer BH→SA | AFS rejected (awaiting quote; payout to SA not in corridor) → simulated fallback | — |
| SAR 100,000 contracting, 12-month retention | mada: simulated fallback (lite hold too short); credit card: over SAR 50,000 limit | — |

Note: with these prices, cards at SAR 20,000 fail the 0.5% rule for every candidate. That is a commercial finding, not a bug.

### Tests
`src/lib/multi-routing.test.ts`: 16 passed (founder cases, cap, cheapest, no split legs, locked deal, approved-only config, simulated_only unchanged, PGlite: self-approval refused, immutable records, route lock triggers, cross-provider flag stays OFF). Full suite: **206 passed, 10 skipped**. Build OK. Authenticated console UI not verified in a browser in this run.

### Simulated / waiting for providers
- Only the simulated provider executes; lite, Geidea, Tap, AFS remain NOT CONNECTED.
- Waiting: lite written quote (and hold period for cards/wallet), AFS quote, corridors and specifications, Tap marketplace/split-payout answers, Geidea payout and hold terms.

### Migration numbering fix
Snapshot files were out of step with the journal (`0027_snapshot.json` belonged to journal idx 25 `0027_market_survey`, and two snapshots shared a parent). Only metadata was changed: `0027_snapshot.json` renamed to `0025_snapshot.json` and the `prevId` chain re-linked (0024 → 0025 → 0026). No applied SQL file or data was edited or dropped; `drizzle-kit check` passes. The tool names migrations by journal position, so the new file is `0027_multi_provider_routing.sql` (it sits next to the older `0027_market_survey.sql`; different tags, no collision). It applied successfully.

## Finance Center reorganised around providers (27 Oct 2026)

### New structure (`/console/finance`)
| Section | URL | Contents |
|---|---|---|
| Overview | `/console/finance` | Sandbox banner, routing mode, provider strip with job chips, pending approvals and reconciliation counts, totals by currency |
| Providers | `/console/finance/providers` | Card grid + "Add provider". Provider page `/providers/$providerId` with tabs Profile, Connection (API), Jobs & coverage, Prices, Limits & holding, Activity |
| Routing | `/console/finance/routing` | Mode, warnings, ordered rules, route simulator (six founder cases), coverage matrix |
| Transactions | `/console/finance/transactions` | List/detail; each row shows routed provider and rule version |
| Operations & approvals | `/console/finance/operations` | Approvals inbox (all proposal types; approve/reject with reason; proposer cannot approve) + refunds/disputes queue |
| Reconciliation | `/console/finance/reconciliation` | Unchanged |
| Reports & monitoring | `/console/finance/reports` | CSV export + provider health |

Old URLs redirect: `/queue` → `/operations`, `/monitoring` → `/reports`, `/multi-provider` → `/routing`.

### Real vs stubbed
| Item | Status |
|---|---|
| Provider profile, rename (EN/AR), status, archive, add provider | Real (sandbox). Proposal + second-admin approval. Codes fixed; archive blocked while an enabled rule pins the provider or an unused quote is routed to it; never hard-deleted. |
| Jobs & coverage per provider | Real. Routing uses jobs + price book. Turning a job off affects only new routes; funded deals keep their provider. |
| Limits & holding | Real (max per payment, daily limit stored, settlement days stored, max hold per method). Daily limit and settlement days are recorded only; not yet enforced. |
| Credentials | Real storage: AES-GCM encrypted in `finance_provider_credentials` (service role only), key `FINANCE_CREDENTIAL_KEY` (server secret). Browser receives only `••••last4`, who and when. Set/replace/remove are proposals; active only after a second admin approves. Sandbox only; production credentials refused. |
| Test connection | Simulated adapter: internal check. lite, Tap, Geidea, AFS, generic: stubs return "Adapter not built yet: waiting for the provider's official API documentation" (never success). Every test is recorded. |
| Webhook URL | `/api/public/finance-webhook/{code}/{sandbox|production}` exists and refuses every request (501) without reading or storing it. |
| Holding / conditional release | Pending approval for every candidate; simulated only for the demo provider. |
| Production | Locked (`liveFlags` false); checklist shown on each provider page. |

Seeded jobs: lite mada + bank transfer On, credit card Off; Geidea credit card On, mada Off; Tap all Off; AFS all Off (awaiting quote); simulated all On. Effect: SAR 20,000 credit card now routes to Geidea (cost SAR 481) and still fails the 0.5% margin rule.

### What each provider must send before its adapter can be built
| Provider | Needed |
|---|---|
| lite | Written price quote (mada, cards, wallet bank transfer, hold periods); official API docs; sandbox merchant ID + keys; webhook spec (events, signature algorithm, retries); payout/refund API and settlement report format |
| Geidea | API docs for checkout, refunds and payouts; sandbox credentials; webhook signature spec; payout corridors and hold terms |
| Tap | Integration meeting outcome; marketplace / split-payout answers; API docs; sandbox keys; webhook spec |
| AFS | Price quote; supported methods, countries and currencies (incl. BenefitPay / Benefit debit); API docs; sandbox credentials; webhook spec; payout corridors |

### Migration
`0030_provider_management.sql`: credentials table, new proposal kinds (profile, jobs, limits, credential, rejection, connection test), approval/rejection logic, routed provider columns on the transaction view. The tool generated it as 0028; only the file name and its journal tag were changed to 0030 after it applied (applied-state tracking uses the journal timestamp, not the name). `drizzle-kit check` passes. 0026/0027 untouched.

### Tests
`provider-management.test.ts` (10) + updated `multi-routing.test.ts` (16): no secret returned, masked display, second admin activates credentials, stubs never succeed, job off vs funded deal, rename keeps code, archive blocked, founder seeds. Full suite: 216 passed, 10 skipped (existing database-race tests). Browser check signed in as admin: all sections at 375px and 1280px, no page errors, no horizontal page scroll; test connection on lite showed "Adapter not built yet".

## Moyasar — TEST MODE ONLY (5 Dec 2026)

Founder request: connect Moyasar with sandbox keys only. Nothing published. `liveFlags` stay false; live keys are refused in code.

### What works
| Item | Status |
|---|---|
| Keys | Project Settings → Secrets only: `MOYASAR_TEST_PUBLISHABLE_KEY`, `MOYASAR_TEST_SECRET_KEY`, `MOYASAR_WEBHOOK_SECRET`. Never in chat, code, logs, docs or the console forms. Server guard accepts only `pk_test_` / `sk_test_`; anything else (including `pk_live_` / `sk_live_`) blocks the provider. The secret key is used on the server only; the publishable key is sent to the browser for the card form. |
| Provider `moyasar` | In the registry with profile, jobs and limits like the others. Jobs: mada + credit card On (SA, SAR); Apple Pay and everything else Off; refunds Off. Status starts "Not connected". |
| Price book | Two rows marked "Provisional — no written quote yet", equal to the simulated provider cost (mada 0.8% + 1, cards 1.9% + 1) so the D-66 margin check still runs. Not Moyasar's prices. |
| Test connection | Real authenticated `GET https://api.moyasar.com/v1/payments?limit=1` (Basic auth, secret key + ":"). Recorded like other tests; shows success or Moyasar's exact reply (checked with an invalid test key: "HTTP 401: authentication_error — Invalid authorization credentials"). |
| Funding | Only when the quote's route is `moyasar` (needs `routing_mode = price_book_sandbox`, approved by a second admin) and the test keys are set. The payment page shows Moyasar's embedded form (`Moyasar.init`): amount in halalas from the accepted quote, SAR, `methods: ['creditcard']`, description `INSIGHT deal <ref>`, metadata `deal_id`, `quote_id` and, for a milestone payment, `milestone_id`. |
| Return address | `/api/public/payment-return?id=…`. Fetches `GET /v1/payments/{id}` with the secret key and requires: `status = paid`, amount and currency equal to the quote, metadata matching, not live. Then calls the same funding function the simulated provider uses (`fundDealCore`). Idempotent on the Moyasar payment id. A failed payment is stored as a failed attempt; the deal is not touched. |
| Webhook | `/api/public/finance-webhook/moyasar/sandbox` handles `payment_paid`, `payment_failed`, `payment_refunded`, `payment_voided` and Moyasar's one-time `webhook_verification` code. `secret_token` compared in constant time; `live` must be `false`; the payment is fetched again from the API before acting; same idempotent path as the return address. `/production` is refused. |
| Private storage (D-68) | `provider_payments` and `provider_webhook_events`: service role only, no customer or staff-browser access. The webhook secret token is stripped before an event is stored. Customer-facing transactions keep the neutral provider code and reference. |
| Console | Providers → Moyasar → Connection shows which secrets are set (never their values), the webhook verification code for 30 minutes, and the latest test payments with result and reason. |

### Rules kept
- No direct database writes for party actions; simulated provider, fees, caps, approvals and public pricing unchanged (public pricing stays on simulated behaviour).
- One deal = one provider. The simulated funding call is refused for a deal routed to Moyasar once test keys are set, so the card payment cannot be skipped.
- With no Moyasar keys at all, a deal routed to Moyasar behaves like every other not-connected candidate: the simulation runs.
- Paid at Moyasar but not applicable (expired quote, second payment for the same quote, frozen deal…) → stored as `needs_review`, staff notified, nothing applied automatically.

### Not in this step
- **Refunds / voids through Moyasar**: not built. A refund or void done in the Moyasar dashboard is recorded and staff are alerted; the deal is not changed. Needed: Moyasar's refund call tied to the existing two-person refund and dispute decisions, partial refunds, and settling Insight's refund record only on Moyasar's confirmation.
- **Payouts through Moyasar**: not built. The payout leg of a Moyasar-routed deal runs on the existing simulated path (the payout corridor SA/SAR is listed on the provider only so the one-provider rule can route the deal). Needed: Moyasar's written answer on payouts and split payouts (auction owner/organiser legs), holding terms, and a written price quote.
- Apple Pay / STC Pay: Off.

### Tests
`src/lib/moyasar.test.ts`: key-prefix guard, halalas conversion, amount / currency / metadata mismatch rejected, `live = true` rejected, bad webhook token rejected, live webhook rejected, idempotent double callback, simultaneous callback + webhook, failed attempt, duplicate payment for one quote, refund after funding, registry and provisional prices. Existing tests updated only where the provider list or the moved funding file required it.

### Migration
`0041_moyasar_sandbox.sql` (additive: the two private tables). The tool generated it as 0029; the file and its journal tag were renamed to 0041, as done for 0030. `drizzle-kit check` passes.

### Unverified
- No real Moyasar payment has been made yet (no keys in the project): form submission, 3-D Secure, the real return and webhook payloads are untested end to end.
- Moyasar's documented payment object has no `live` field. Test mode is enforced by accepting only `sk_test_` keys (a test key cannot read live payments) and by rejecting `live = true` if it ever appears; webhooks must say `live = false`.
- The form shows "Powered by Moyasar" and its own test-mode line. Not hidden.
- The webhook does its work (re-fetch + funding) before answering, usually a few seconds; there is no background queue on this hosting. Moyasar retries non-2xx replies and the path is idempotent.
- The auction winner screen was not adapted: a Moyasar-routed auction payment tells the winner to use the payment page.
- Signed-in screens (payment page with a live card session, console panel) were not browser-tested; the embedded form itself was rendered at 375px and 1280px.

## Moyasar sandbox end-to-end test (5 Dec 2026, 23:29–23:43 UTC)

Run through the normal screens with fictional accounts. Nothing published.

| Step | Result |
|---|---|
| Test connection from the Connection tab | Recorded: Connected to Moyasar test mode (HTTP 200) |
| `routing_mode = price_book_sandbox` | Proposed by admin@, approved by a second admin |
| SAR 500 goods deal DL-66953, SA buyer and SA seller | Credit card quote routed to `moyasar` (seed-1/R2); buyer total SAR 672.04 (fee 149.60 + VAT 22.44) |
| Test Visa 4111 1111 1111 1111 + 3-D Secure emulator | Paid; return address applied it; deal `held`; one funding transaction PAY-D1A54898; invoice INV-1133 |
| Webhook `payment_paid` on the dev address | HTTP 200, stored, no second funding |
| Ledger | Deal debits = credits = 1,172.04; held 500.00; SAR and BHD ledgers sum to 0 |
| Failed card 4111 1182 5025 2531 on DL-69885 | Deal stays `pending_funding`; failed attempt recorded; no transaction or ledger rows |
| Return to `simulated_only` | Proposed, NOT approved (founder decides) |

### Fixed during the test
- Routing received the buyer's country as the name "Saudi Arabia" instead of "SA", so no rule matched and every method showed "not available". `resolveRoute` now normalizes countries (test added in `multi-routing.test.ts`).

### Open observations (not changed)
- The pay page starts on mada even when the buyer chose credit card on the deal page.
- mada cards cannot be paid through Moyasar today: mada routes to lite (R1), and the card form on the credit card route accepts Visa/Mastercard only.
- A webhook that arrives while the return address is applying the same payment keeps the stored outcome `processing`; it is not updated to `applied` afterwards.
- Customer wording still says the payment provider is simulated (top banner, "Confirmed by the payment provider (simulated)", reference `SIM-…`) after a real test-mode card payment.
- The failed-payment message on the pay page is English only on the Arabic screen.
- The card form's stylesheet file (its file name contains the provider name) is linked in the page source of every page in the dev preview; not visible text.
- Minimum fee makes a SAR 500 deal cost SAR 149.60 in fees (existing pricing, unchanged).
- Still untested: refunds/voids, payouts, milestone payments, auction winner payment, 375px run of the paid flow, the published site.

## Risk fixes after the sandbox test (6 Dec 2026, branch `fix/moyasar-sandbox-risks`)

Code only; no migration, nothing applied to the hosted database, nothing published. Test mode only.

| Risk | Fix |
|---|---|
| Four-eyes could be gamed: an admin promoted a demo account, approved their own proposal with it, then removed the role | `src/lib/approver-independence*.ts`, called by `financeApprove` (all finance_records approvals) and by the approval step of `resolveDisputeCase`. Refused when the approver is the proposer, when the approver's current admin/staff access was granted by the proposer (STAFF_LEVEL entries in `audit_logs`, written by `setStaffRole`), or when that access is less than 24 hours old (`user_roles.created_at` or the latest level change). Clear English/Arabic message. Roles added outside the app have no grant actor, so only the 24-hour rule applies to them. |
| Webhook during an in-flight apply answered 200, so Moyasar never retried | `processing` now answers **503 `processing_retry`**. A claim in `applying` older than `APPLYING_TAKEOVER_MS` (2 minutes, unchanged) is taken over by the next callback or webhook and staff are alerted. The 10-minute auto-release job also retries stale claims and alerts staff once if one is still unapplied. A funding row left `processing` by the interrupted attempt is confirmed on the retry (same quote only). |
| Paid at Moyasar before the quote expired, applied after → `needs_review` | The provider's verified `created_at` is passed into `fundDealCore`; only for a server-verified payment the quote's expiry is checked against that time. Every other check unchanged; payments created after expiry and duplicates for one quote stay `needs_review`; the simulated provider still uses the wall clock. |
| Real test-mode capture labelled `SIM-…` / "(simulated)" / `captured_simulated` | Verified card fundings are confirmed by `confirmVerifiedTestPayment`: reference `CARD-TEST-xxxxxxxx`, "Funding confirmed by the payment provider (test mode)", staff view `captured_test_mode`, deal page custody note says test card. Provider code stays `manual` (D-68). The global demo banner and the dashboard's aggregate line are unchanged. |
| Full provider payment stored | `provider_payments.response` and the payment inside stored webhook events keep only id, status, amount, currency, our metadata keys, created_at and a masked last 4. Existing rows are not rewritten. |
| Failed-payment message English on the Arabic pay page | Arabic added. |

Tests: `approver-independence.test.ts`, `deal-funding-verified.test.ts`, `test-card.test.ts`, `payment-copy.test.ts`, more cases in `moyasar.test.ts`.

### QA follow-up on the same branch (6 Dec 2026)
| Finding | Fix |
|---|---|
| Admins could INSERT/DELETE `user_roles` from the browser (policies `user_roles_insert_staff` / `user_roles_delete_staff` + table grants), skipping the STAFF_LEVEL row | Migration `0042_user_roles_server_only.sql` drops both policies, revokes all writes from PUBLIC/anon/authenticated (SELECT kept for authenticated). The independence check also counts `audit_roles` trigger rows (actor = `auth.uid()`) as grants. |
| Only direct grants were checked; 200-row window | The approver's access must be ≥ 24 h older than the proposal; the grant chain is walked up to 10 levels; any grant by the proposer refuses; missing/truncated (> 5,000 rows, read page by page) or deeper history fails closed. |
| `setStaffRole` wrote roles before its audit row | Service-only `staff_set_level` (in 0042) writes both in one transaction. Until 0042 is applied, the server writes the audit row first and restores the old roles if the role write fails. |
| Unprocessed webhook event types stored raw | Every stored event is minimised. Migration `0043_strip_card_details_from_provider_payloads.sql` strips token, transaction_url and issuer fields from existing rows (jsonb, idempotent). |
| Simulation sweep could label an interrupted card payment `SIM-` | Funding rows with a provider payment for their quote or id are skipped by the sweep. |

QA round 2: the chain walk now follows the approver's whole grant history (any period) and never skips the approver, so a self re-save or a cycle cannot hide the proposer's grant; access explained only by self-grants fails closed. `setStaffRole` and `staff_set_level` refuse changing one's own level and no-op re-saves. 0043 also strips the cardholder name (`source.name`), `ip`, `authorization_code`, `reference_number`, `response_code` and `callback_url`.

QA round 3 (X4): the approval check also walks the PROPOSER's grant chain the same way and refuses when the approver appears in it, and requires the proposer's access to have been at least 24 hours old when the proposal was created. Proposals from staff whose access is under 24 hours old are also refused up front.

**Migrations 0042 and 0043 are NOT applied.** Journal entries idx 30/31 and snapshots were added like 0041 (`drizzle-kit check` passes). The hosted database records drizzle migrations in `drizzle.__drizzle_migrations` (latest: 0041). Migrations 0031–0040 have no journal entry or record there, so they were applied by Lovable's agent outside the drizzle journal; no workflow in this repo applies migrations. Nothing shows that a GitHub sync applies them automatically. After merging, apply 0042 then 0043 deliberately (ask Lovable to apply the pending drizzle migrations, or run `drizzle-kit migrate` with `LOVABLE_DB_MIGRATION_URL`), then check: no INSERT/DELETE policy on `user_roles`, `staff_set_level` exists, and stored payloads have no `token`.

## AML controls, two-step verification and record retention (23 Dec 2026, branch `feat/aml-and-mfa`)

Context: a Bahraini bank asked for AML controls and strong cybersecurity. Framing kept from the founder docs: the licensed partner (bank or PSP) holds the funds and owns the AML/CFT programme; Insight collects data, screens, flags, and gives the partner and staff evidence and case tools. Filing with the Financial Intelligence Unit is decided by the responsible compliance officer, never by Insight; the UI says "for review by the compliance officer" / "prepared (not filed)". No UI text says Insight is licensed, regulated or compliant. Fees, D-66, four-eyes, one provider per deal, D-68 and test-mode-only Moyasar are unchanged.

### Two-step verification (TOTP, Supabase Auth MFA)
| Item | Status |
|---|---|
| Staff guard | `requireStaffAccess` refuses any session whose verified JWT `aal` is not `aal2` (restores SEC-1, removed under D-11/D-62). Every staff, finance and approval server function goes through it. Staff read fallbacks (fee invoice, FX quote, `/api/deal-risk`) use `isStaffWithMfa`. |
| Rollout without lockout | Console shows ONLY the enrolment screen while a staff member has no verified factor; only the code screen with a factor and an aal1 session. Deep console URLs redirect to `/console` until aal2. |
| Recovery | Console → System → Security: one admin proposes a reset with a reason (≥ 10 chars), a different independent admin approves (`assertIndependentApprover` + database four-eyes), the server removes the factor through the Auth admin API; audited (`MFA_RESET_*`). Needs migration 0050. |
| Customers | Optional "Extra protection" in Account & verification. Once on, the app asks for the code at sign-in and funding/release need aal2. `platform_settings.customer_mfa_release_threshold_sar` (default NULL = off) can require aal2 for releases above an amount; changed only by an approved compliance-settings proposal. |

### AML screening (provider-agnostic)
- `ScreeningProvider` interface (`src/lib/aml/screening.ts`): `localListProvider` (Arabic/Latin normalised fuzzy names, threshold 0.88 by default, date-of-birth adjustment; categories sanctions, PEP, internal watchlist; high-risk countries are flags) and `externalVendorStub` (NOT CONNECTED, never reports clear, never trusted alone).
- Lists: staff admins upload CSV (`name,category,country,aliases,date_of_birth,reference`; ≤ 5,000 rows, ≤ 2 MB); replace deactivates previous entries, never deletes; every upload audited (`AML_LIST_UPLOAD`, SHA-256). No real sanctions data is shipped.
- Runs on: identity, business and payout verification by staff (stops on a potential match), funding acceptance (parties never screened), every buyer release and milestone approval (both parties rescreened), and the 10-minute job (`/api/public/auto-release`: onboarding screening of new parties, periodic rescreen by risk rating). A match staff already discounted (same entry and name) is recorded but not raised again.
- Results `clear` / `potential_match`; only two staff members turn a potential match into `confirmed_match` or discount it.
- Money hold: a potential or confirmed match opens one case with `holds_money`; funding, release and payout confirmation are refused in the server (`amlMoneyGate`) and in the database (`guard_money_during_aml_hold`; `run_auto_release` skips such deals). Refunds are not blocked. Customer message gives no detail (no tipping off).

### Transaction monitoring → alerts → cases
- Nine rules (`src/lib/aml/rules.ts`): large deal (SAR equivalent or per-currency), velocity, structuring, repeat counterparties, high-risk cross-border, new account high amount, repeated failed payments, quick refund after funding, payout name mismatch. Thresholds in `platform_settings.aml_rules`, changed only through an approved `compliance_settings_proposal` (second admin, `assertIndependentApprover`). Alerts are idempotent (dedupe key).
- Console → Customers → AML queue: Overview (KPIs, providers, risk ratings with EDD prompts, settings proposals), Alerts (open a case for one party's alerts), Cases (assign, notes, https evidence links, status open/under review/escalated, decisions discount / confirm match / close / lift hold under four-eyes in the database, prepare case file), Lists.
- "Prepare suspicious-activity report" compiles parties, deals, transactions, ledger, timeline, documents, screenings, alerts and notes into JSON (SHA-256, PDF view); recorded in `aml_case_files` with status `prepared_not_filed` only.
- Support-only staff cannot see AML data (they talk to customers).

### Customer risk rating (staff only)
Low/medium/high from KYC status, country, PEP flag, deal sizes and alerts (`src/lib/aml/risk-rating.ts`); high = EDD required; rescreen every 365/180/30 days (configurable).

### Record retention
- `RECORD_RETENTION_YEARS = 10` (`src/lib/aml/retention.ts`) and `platform_settings.record_retention_years` (default 10, CHECK 10–30, approved proposal only), counted from the end of the relationship (only `account_state = 'closed'` ends it).
- Migration 0052 refuses DELETE/TRUNCATE of deals and their transactions, ledger, invoices, events, disputes, evidence and attachments, KYC documents, profiles, business profiles, payout accounts, audit logs and all AML tables during retention; TRUNCATE revoked from browsers. Deleting an auth user therefore fails while records are retained: account deletion requests are handled as closure.
- Exceptions: the sandbox demo reset (`insight.demo_reset` flag; remove before live operations) and withdrawing an identity upload that was never reviewed.
- Found and fixed: customers could delete their own reviewed identity files from storage (policy now limited to unreviewed uploads), and the client deleted the file before the record.
- Checked: there is no customer data-export or deletion flow yet; `interest_register` deletions (prospects, no relationship) are not retained records.

### Security hardening
Every response gets HSTS (https), nosniff, Referrer-Policy, Permissions-Policy, enforced `frame-ancestors`/`base-uri`/`object-src` (and X-Frame-Options DENY on insightsettle.com), plus a report-only full CSP. Best-effort per-instance rate limits on the payment return, card webhook, AI staff endpoints, `/api/v1` and server functions (429 + Retry-After). A durable edge rate limit is still needed.

### Migrations (files only, NOT applied)
| File | Journal | Content |
|---|---|---|
| `0038_0050_mfa_reset_and_compliance_settings.sql` | idx 38 | `mfa_reset_requests`, settings columns, `compliance_settings_proposal` in `finance_append_record` |
| `0039_0051_aml_screening_monitoring_cases.sql` | idx 39 | AML tables, RLS, guards, case functions, money hold, auto-release patch |
| `0040_0052_record_retention_guard.sql` | idx 40 | retention guard, TRUNCATE revoke, KYC storage delete policy |

Generated with `drizzle-kit generate --custom` after the `0037_0049_apply_pending_noop` entry (the `00NN_` prefix is the journal position, the second number the planned migration number). `drizzle-kit check` passes. Apply in order 0050 → 0051 → 0052 (ask Lovable to apply pending drizzle migrations, or `drizzle-kit migrate` with `LOVABLE_DB_MIGRATION_URL`). Until applied: staff two-step is already enforced (no migration needed), AML gates are skipped with a warning (money flows unchanged), console pages say "not installed".

**Before merging:** every staff account must be able to enrol an authenticator app (the console asks on next sign-in); check that MFA (TOTP) is enabled in the project's auth settings.

### Tests
`mfa.test.ts`, `aml/aml.test.ts`, `aml-gates.test.ts`, `compliance-migrations.test.ts` (real 0047/0048/0050/0051/0052 on PGlite, twice), `http-security.test.ts`.

### Needs a human or a vendor
- External sanctions/PEP list subscription and its adapter (World-Check, ComplyAdvantage or similar) and the right to use any uploaded list.
- Appointment of a compliance officer (MLRO) and the partner's written AML/CFT responsibilities; calibration of thresholds.
- Registration with the Financial Intelligence Unit (by the licensed party / compliance officer) and the filing procedure.
- External penetration test; durable edge rate limiting; enforcing the full CSP after reviewing report-only violations.
- Beneficial-owner fields do not exist in onboarding yet (the authorised person is screened).

### QA round 1 fixes (23 Dec 2026, same branch)
| Finding | Fix |
|---|---|
| C1 two-step only in server functions | Migration `0041_0053_staff_aal2_rls.sql`: one RESTRICTIVE policy `staff_requires_aal2` on every RLS table in `public` and on `storage.objects`: a staff session (admin/super_admin/staff) needs `aal = aal2` in its JWT. Customers, anon and service role unchanged. Checked on real PostgreSQL with the hosted policies: an aal1 admin can no longer read AML/KYC rows, change a verified IBAN, edit fee rules or approve documents; aal2 can; customers keep their access. New tables must call `apply_staff_aal2_policy('public.<table>')`. Console identity review now runs on the server (`src/lib/kyc-review.functions.ts`). |
| H1 held organiser aborted auto-release | `aml_deal_on_hold` (buyer, seller, any split beneficiary) is used by the money guard and patched into `run_auto_release` (case-insensitive match, also works on a later rewrite of the function; re-run the block after any migration that replaces it). `heldDealIds` counts split beneficiaries; each simulated confirmation runs in its own try/catch. |
| H2 AML rows in Staff history | AML tables write minimal audit rows (ids, action, actor). `listAuditLog` hides AML tables and `AML_*` actions from staff without AML access (support level). |
| H3 false positives | A money hold needs a STRONG match: score ≥ 0.95 (`holdThreshold`), every listed token ≥ 0.9, no contradicting date of birth or nationality, and a corroborating identifier (same DOB or nationality) or a full same-script name of 3+ tokens; or the same DOB with score ≥ 0.85. Weaker matches (≥ 0.88) create a `screening_review` alert without a hold. PEP matches never hold (enhanced due diligence instead). Cross-script token scores are capped by skeleton length (≤ 2 consonants: 0.8; 3: 0.9; else 0.95). Calibration test with QA's 40 fictional entries and 1,400 fictional customers: 0 holds when DOBs differ; 1 hold (0.07%) and 166 review alerts (11.9%) when no DOB exists anywhere; every same-name + same-DOB case holds, including one Arabic spelling. |
| M1/M2 re-raised decisions | Decided matches (discounted or confirmed) are keyed by list code + normalised listed name + screened name, so a list replace or a lifted hold is not undone; only a new or different match holds again. |
| M3/M4 step-up gaps, card payments while held | `approveMilestone` and `getCheckoutSession` check two-step (extra protection / amount setting); the checkout also calls `amlMoneyGate` before any payment is created (`mode: "paused"`). Extra-protection copy now says exactly what is enforced. |
| M5 lockout | A staff member may request a reset of their OWN factor from the two-step screen ("I lost my authenticator", allowed at aal1); an admin who is neither proposer nor target approves, so two admins are enough. Customer resets: support-capable staff propose, an admin approves. After an approved reset the target's sessions are revoked (`revoke_user_sessions`; already issued access tokens expire within the JWT lifetime). |
| M6 support saw match details | Staff without AML access get "Verification is paused for review by the compliance team". |
| M7 list upload | One database function per change (`aml_list_stage`): append applies at once; replace and deactivate are proposals applied atomically by a second admin (`aml_list_decide`). The service role can no longer write list tables directly. |
| M8 refunds on confirmed matches | Refunds are refused while a CONFIRMED match is on hold (pending the compliance officer); allowed for potential matches and after an approved lift-hold. |
| LOW | Subject of a case cannot propose/approve on it; the service role has no direct UPDATE/INSERT on `aml_cases` (changes only through definer functions: create, assign, status, propose, decide), so the decision flag cannot be used from a plain session; relationship end = no open deal and the last activity (closure or last change); `mfa_reset_requests` retained; fail-open only when `aml_installed()` (to_regclass) says the tables are absent; MfaGate retries a failed lookup (customers are never blocked by it); Arabic copy fixed (قضية/القضايا, step-up wording, ی/ک normalised); 0050 adds the kind constraint NOT VALID if unknown kinds exist; web CI also runs on pull requests. No internal CSP report endpoint exists, so report-only CSP has no report URI. |

### Break-glass for staff two-step (only if every admin is locked out)
1. In Lovable Cloud → Project Settings → Secrets set `STAFF_MFA_REQUIRED=off` (server functions stop requiring aal2; every use is logged as `BREAK-GLASS`).
2. If someone must use the console's direct database reads, in the database SQL editor run `UPDATE platform_settings SET staff_mfa_break_glass_until = now() + interval '1 hour' WHERE id;` (database policies accept aal1 staff until then; it expires by itself).
3. Enrol or reset the factors (Console → Security), then remove the secret and run `UPDATE platform_settings SET staff_mfa_break_glass_until = NULL WHERE id;`.
4. Record who did it and why in the incident log.

### Retention notes
- Relationship end: any open deal = active. Otherwise the latest of profile change, last deal change and last AML case change (account closure or last activity).
- Deleting a user from the database dashboard cascades to `profiles` and is refused while records are retained; close the account instead.
- No application code deletes audit rows. (PR #4 adds an append-only audit trigger with a `insight.retention_purge` session flag; any future purge job must set it inside a server-only function.)

### Before merging
- Enable TOTP MFA in Lovable Cloud → Auth (factor enrolment and verification) before merging; otherwise staff cannot enrol and the console stays on the enrolment screen.
- Merge order: PR #3 (this branch) first, then PR #4 on top of it; PR #4's migrations are regenerated as journal 42+. PR #4 rewrites `run_auto_release`: after its migration, re-run the auto-release block of 0051 (it matches the new function and inserts the AML skip).

### QA round 2 fixes (23 Dec 2026, same branch)
| Finding | Fix |
|---|---|
| N1 true match with same DOB not held | Residence (`profiles.country`) is never used as nationality. Nationality is an ISO-2 code from a dropdown (`profiles.nationality_code`, 0051; the free-text field is kept for display). A same-DOB sanctions/watchlist match is strong (hold, case titled "High: …") whatever the nationality or word order. QA repros (Omar Hussein 1970-01-01 SY vs resident SA; Khalid Saad Al-Harbi YE vs AE) hold. |
| N2 cross-script, no DOB, no alert | Review threshold across scripts 0.80 (`crossScriptReviewThreshold`). «زيد قمر» / «خالد سعد الحربي» create `screening_review` alerts. |
| N3 restrictive policy performance | 0053 rewrites every policy in public and storage that called `auth.uid()` bare to `(SELECT auth.uid())` (79 policies wrapped, 0 bare left). 400k-row check: a customer's notifications list went from a sequential scan (410 ms) to `Index Scan using notifications_user_created_idx` (1.4 ms). |
| N4 refund-only exit | New four-eyes decision `refund_only` on a confirmed match: the buyer's refund passes, release and payout holds stay. `run_auto_release` never pays a party with a confirmed match, even after `lift_hold` (`aml_deal_auto_release_blocked`). |
| N5 cancel could lose the refund | `aml_cancel_pending_deal` cancels and records the refund in one locked step; if a confirmed match freezes the refund the deal is not cancelled and staff are alerted. Milestone dispute refund no longer crashes on a refused insert. Isolated from PR #4's cancel function. |
| N6 screening CPU | The list is indexed once (first consonant of each token, same across scripts) and only candidates are scored; lists load once per job run or money step; job batch 10 parties. 5,000 entries × 3 aliases: about 60 ms per party (4 subjects). |
| L1 break-glass | Trigger caps the window at 4 hours and writes `STAFF_MFA_BREAK_GLASS_SET/CLEAR` audit rows; only admin-level staff pass during the window. |
| L2 owner notices | In-app notice (and the `security-notice` email when the email service is configured) when a reset is requested for an account and when it is completed. |
| L3 | Only "does not exist" errors count as a missing migration. A failed session revocation shows "approved, factor removed, sessions NOT revoked" with a retry. |
| L4 | 0050–0052 apply over their first versions: new columns use `ADD COLUMN IF NOT EXISTS`, CHECK constraints are dropped and re-added by name, the first auto-release patch is replaced. Tested on PGlite with the round-1 files and on PostgreSQL with QA's upgrade script. |
| L5 | Swapped name order is alert-only unless the DOB matches. |
| L6 | `aml_install_state()` checks all 8 AML tables; only `none` skips the gate, `partial` fails closed. |
| L7 | No self-review of identity documents; changing an earlier review needs a reason (10+ characters) and writes `KYC_REVIEW_CHANGED`. |
| L8 | Merge order corrected: PR #3 first, then PR #4. |

Calibration (QA's 40 fictional entries × 1,400 fictional customers): no DOB anywhere 1 hold (0.07%), 243 review alerts (17.4%); entries with DOB and customers with another DOB 0 holds, 0 alerts; entries and customers both with nationality code SA and no DOB 20 holds (1.43%), 224 alerts (16.0%). Review alerts do not hold money; the rate is high with name-only data and drops as dates of birth and nationality codes are collected.

### QA round 3 fixes (23 Dec 2026, same branch)
| Finding | Fix |
|---|---|
| H1 pre-filter missed spelling variants | The first-consonant key pre-filter is gone. Every match strength needs every listed token to reach 0.8 similarity, so a name or alias is scored in full only when each of its tokens has a screened token that reaches 0.8 (checked lazily per distinct token, with a Jaro-Winkler upper bound first). The result is the same as scoring every name and alias; per entry the strongest variant wins. A joined Latin article matches the separate "Al-"/"El-" (Alotaibi = Al-Otaibi, Alrashid, Elsayed); see QA round 4 for how. Gaddafi/Qaddafi/Kadhafi, Gamal/Jamal, Qasim/Gasim, Jassim/Gassim, Yosef/Josef, Ahmed/Achmed and the article pairs hold with the same DOB. QA corpus (360 names × 12 entries): brute force 27 review alerts, provider 27, 0 missed holds, 0 missed alerts; with the same DOB 27 holds, provider 27, 0 missed. |
| M1 milestone and retention auto-release | `runMilestoneJobs` checks `aml_deal_auto_release_blocked` before each automatic milestone and retention release (fails closed). The database refuses any release without an actor, or with the `-RELEASE-AUTO` key, on a deal with a held or confirmed-match party. |
| M2 refund_only paid a matched buyer | `refund_only` is available only when the matched party is the seller or a payout beneficiary of an open deal; it covers the deals listed at the decision (`refund_deal_ids`); a deal created later needs a new four-eyes decision. A refund to a confirmed buyer stays frozen (that needs the compliance officer and the partner, then `lift_hold`). The case shows which deals are covered. |
| M3 index build | Linear build (distinct tokens stored once, skeletons computed on first use) and one cached index per list version (FNV fingerprint of every screened field). 50,000 entries × 4 names: about 300 ms to build. A party (4 subjects) against 5,000 × 3 aliases: about 10 ms; against a varied 50,000-entry list: about 150–200 ms. |
| M4 identity fields after verification | No second lock here (PR #4 F-04 locks identity fields); `nationality_code` stays a plain column. A change to `full_name`, `date_of_birth` or `nationality_code` sets `party_risk_ratings.next_rescreen_at = now()`, so the next job run rescreens the party. |
| L-a break-glass via DELETE + INSERT | The break-glass trigger covers INSERT and refuses DELETE of the settings row. |
| L-b cancel with several fundings | `aml_cancel_pending_deal` locks every funding row, refuses while one is pending or processing ("Funding in progress, try again in a few minutes"), and records one refund per confirmed funding (keys `…-REFUND-CANCEL`, `…-2`, …). |
| L-c KYC review only in the server | A trigger refuses changes to `status`, `reviewed_by`, `reviewed_at` and `review_note` from browser roles; the staff console's server function (service role) does the review. |
| L-d completion notice | The notice says "your sessions were ended" only when revoking them succeeded; otherwise "any session still open will end within an hour" (in-app and email, EN/AR). |

Calibration after H1 (same QA data as round 2): no DOB anywhere 1 hold (0.07%), 292 review alerts (20.9%); entries and customers both SA with no DOB 20 holds (1.43%), 273 alerts (19.5%). The review rate is higher than in round 2 because the old pre-filter dropped some matches that brute force finds; holds are unchanged.

Migrations still apply cleanly on PostgreSQL fresh, over the round-1 files, over the 4b74f53 files and over the 3ee3800 files (each run twice).

### QA round 4 fix (23 Dec 2026, same branch)
| Finding | Fix |
|---|---|
| HIGH joined al/el stripping dropped real matches (Alexander/Aleksandr Lukashenko, Ilham Aliyev/Aliev, Alexis/Aleksis) | Tokens are no longer changed and the allow-list is gone. For a Latin token of 6+ letters starting with al/el, `tokenSimilarity` compares both forms (with and without the article) and keeps the higher score; the list pre-filter checks the same forms, so the provider still equals brute force. Alexander/Aleksandr Lukashenko 0.973 again (strong with the same DOB), Aliyev/Aliev 1.0, Alotaibi = Al-Otaibi and Alrashid = Al-Rashid still 1.0. Alan, Elias, Aldo, Elham, Alia, Alaa, Ali, Elsa and Alexei, Alfonso, Elijah, Almeida stay whole. |

QA's differential test (now a permanent test, `src/lib/qa-round4/`): 7,200 subjects, 851,940 subject–entry pairs, 8,266 name matches (550 strong), 0 differences; 40 multi-subject calls, 0 differences; 30,000 near-threshold pairs, 0 differences. Calibration unchanged from round 3 (no DOB 1 hold, 292 alerts; SA/SA no DOB 20 holds, 273 alerts). Known trade-off kept from round 3: a Latin name whose article-less form equals a listed name (Elmira ≈ Mira, Alvarez ≈ Varez) scores as a match; it holds money only with a corroborating identifier or a long name: the same date of birth, OR a matching nationality code (names of 2+ tokens), OR a full same-script name of 3+ tokens.

## Security review fixes (23 Dec 2026, branch `fix/security-review-findings`)

Findings from the internal security review (F-xx numbers). Code and migration files only: **nothing applied to the hosted database, nothing published.** Moyasar stays test mode only; fees, D-66 margins and four-eyes rules are unchanged. MFA (F-01), security headers/CSP (F-06), AML and record retention are handled on the separate `feat/aml-and-mfa` branch.

### Migrations (NOT applied) — apply in this order after merging
1. `0042_0054_sec_money_races.sql` — one whole-deal / retention / milestone release, one ledger posting per transaction and account; locked `request_buyer_release`; one cancel function `aml_cancel_pending_deal` (0051's, extended with the staff mode); funding refused on a closed deal; `run_auto_release` locks the deal row and needs delivery evidence. Refuses to run if duplicates already exist (none on 23 Dec).
2. `0043_0055_sec_identity_and_grants.sql` — server-only `account_type`, identity fields locked once verified, column-level profile grants, KYB-backed "verified business", legacy deal/term/KYC direct-write policies dropped, `has_role` no longer answers about other users, trigger functions not callable through the API, TRUNCATE/TRIGGER/REFERENCES and anon writes revoked, bucket size/type limits.
3. `0044_0056_sec_audit_integrity.sql` — actor/IP/user agent on audit rows, ID numbers and IBANs masked (existing rows redacted once), `audit_logs` / `ledger_entries` / `tax_invoices` / `finance_records` append-only, audit triggers on the tables that had none.
4. `0045_0057_sec_four_eyes_limits_cleanup.sql` — fee-waiver and settlement proposals, per-user rate limit, party message guard, `ad_media_jobs` dropped and `ad-media` bucket private, `sec_cron_secret_to_vault()`.

After merging main (PR #3, journal idx 38–41 = 0050–0053) these are journal idx 42–45 (`0042_0054_…` to `0045_0057_…`, newer timestamps); `drizzle-kit check` passes. Apply after 0050–0053.

After applying, check: `deal_transactions_one_deal_release` and `ledger_entries_one_posting` exist; no policy `deals_insert_party` / `kyc_documents_insert_own`; `has_function_privilege('authenticated','public.request_buyer_release(uuid,uuid,numeric,numeric,text,text,text,text)','execute')` is false; a test UPDATE on `audit_logs` is refused.

### Behaviour changes to know
| Area | Change |
|---|---|
| Buyer release (web + `/api/v1/release`) | Idempotent: key `<ref>-RELEASE-BUYER-<attempt>`; a repeated or concurrent request returns the existing release ("already recorded — no second payout"). |
| Cancelling an unpaid deal | Refused while a payment is being confirmed. A payment confirmed on a deal that was closed meanwhile does not reopen it: it is recorded and staff are alerted for a refund review. |
| Automatic release (F-16) | Still after the agreed inspection period, still skipped for disputes, cancellation reviews and frozen deals, **and now only with delivery evidence**: a carrier tracking number recorded with the shipment, or a "Proof of delivery" / "Shipping document" uploaded by the seller. A delivery confirmed by the seller alone is labelled "declared by the seller" and the funds wait for the buyer's confirmation (or a dispute). Milestone and retention auto-release rules are unchanged. |
| Business status (F-03) | Members can no longer choose "Business". The account type becomes business when staff approve the business details (KYB). Partner API and auction organising need verified KYC **and** approved KYB. The existing demo auction organiser and the existing partner account owner have no approved KYB: verify their business details in the console before using those flows. |
| Identity (F-04) | Once verified, name, ID type/number, date of birth, nationality, country and address are locked; "Request re-verification" returns the status to pending and alerts staff. |
| KYC documents (F-05) | Recorded and reviewed through server functions (support level or higher); reviewers cannot review their own documents. |
| Fee offers (F-12) | A special fee offer is a proposal; it applies only after a second, independent admin approves it in Finance › Operations & approvals (proposer can never approve; `assertIndependentApprover`). Removing an offer applies at once. With a connected provider, staff confirmation of a payout or refund also becomes a proposal. |
| Party messages (F-14) | Notification titles come from fixed templates; the party's words appear only as a quote labelled "Written by the buyer/seller, not by Insight". Staff alerts only for evidence and help requests; 20 notices per 10 minutes per deal and user. Chat messages from parties are always stored as party messages under the profile name. |
| AI endpoints (F-15) | Dispute analysis and document review need a deal the caller is a party to (or staff); 10 requests per hour per user (staff risk review: 30). |
| Sessions (F-07) | The app signs out after 15 min of inactivity for staff and 30 min for members, and after 12 h (staff) / 7 days (members) from the last sign-in; staff server calls refuse sessions older than 12 h. "Sign out of all devices" added. |
| Audit (F-08/F-09) | Staff writes carry the staff member's id (header trusted only on service-role requests), IP and user agent. Audit, ledger, invoice and finance tables are append-only; corrections are new rows. A future retention purge must set `insight.retention_purge = on` inside a service-only function. |
| Dependencies (F-13) | zod 4.6.7, vite 8.1.7, seroval 1.6.12, undici 7.30.5, dompurify 3.5.2. |

### Data shared with the AI provider (F-15)
Dispute analysis sends the deal reference, the dispute description, the desired outcome and evidence file names/sizes; document review sends the deal summary, notes and up to 4 uploaded documents (contracts, identity papers if the member attaches them); the staff risk review sends up to 25 deal summaries with messages. All go through the Lovable AI Gateway to the OpenAI model `openai/gpt-6-astra` with `store: false`. The gateway's and OpenAI's processing region and retention terms are not confirmed; they belong in the privacy notice and the DPA before the bank review.

### Settings the founder must change (dashboard, not code)
- **Auth › Sessions** (Supabase / Lovable Cloud): *Time-box user sessions* 12 h (the platform setting applies to all users; the app adds the 7-day member limit and the 15/30-minute inactivity limits), *Inactivity timeout* 30 min. Then revoke existing sessions (226 open, oldest from September).
- **Auth › Passwords** (F-29): minimum length 12, leaked-password protection on; confirm the sign-in rate limits.
- **Cron secret** (F-23): rotate `LOVABLE_CRON_SECRET`, then in the SQL editor `select vault.create_secret('<new secret>', 'insight_cron_secret'); select public.sec_cron_secret_to_vault();` and confirm `cron.job.command` no longer contains the bearer value. If Lovable later rewrites its managed cron jobs, run the function again.
- **Storage**: the `ad-media` bucket becomes private (0057); delete its 59 files if the ad no longer needs them.
- **KYB**: approve the business details of the demo auction organiser and the partner account owner if those demos must keep working.

### Tests
New: `sec-money-races.test.ts` (PGlite + real PostgreSQL sessions when `RELEASE_RACE_DATABASE_URL` is set: two buyer releases at once, buyer release vs automatic release, cancel vs funding, delivery evidence), `money-guards.test.ts`, `delivery-evidence.test.ts`, `sec-identity.test.ts`, `sec-audit.test.ts`, `sec-four-eyes.test.ts`, `session-policy.test.ts`.

### QA round 1 fixes (23 Dec 2026)
| Item | Fix |
|---|---|
| M1 payout redirect | Any signed-in caller (staff included) who changes IBAN, holder name, currency or country resets `verified`; nobody verifies from the browser; the admin branches of `pa_upd` / `bp_upd` are removed. Only the server verifies (`verifyPayoutAccount` / `verifyBusinessProfile`, audited). There is no staff edit path for a member's bank details; one would need a new four-eyes server function. |
| M2 evidence videos | `deal-files` accepts MP4, MOV, WebM and GIF; bucket ceiling 100 MB; the app keeps documents and images at 10 MB (`src/lib/upload-policy.ts`, same list as the migration). |
| M3 inactivity | The browser checks the stored activity time before recording new activity (a fresh sign-in is never idle); staff expiry signs out every session (`scope: global`); the server tracks staff inactivity per session id (`sec_staff_session_touch`, 15 min) and refuses staff tokens without a sign-in time or session id. |
| L1 | A tracking value needs at least 6 letters or digits to count as delivery evidence. |
| L2 | A failed automatic release is retried on the next run with key `<ref>-RELEASE-AUTO-<n>`. |
| L3 | No admin bypass for protected profile fields; `profiles_update_staff` dropped. Staff changes go through server functions. |
| L4 | Dates of birth, registration and tax numbers are masked as well; every masked value gets a keyed hash (`<key>_hash`, SHA-256 over a pepper and the value). The pepper is a random value in the service-only `sec_audit_secret` table, or the Vault secret `insight_audit_pepper` when it exists. It protects audit readers from the raw values; anyone with database admin access can still read the pepper. |
| L5 | At most one open money proposal per item; if the follow-up after an approval fails, the approval stays recorded and the item appears under "Approved, not yet applied" with a Retry button. |
| L6 | A payment confirmed on a closed deal can be refunded with a `refund_proposal` (console deal page › Payment records); the refund row is created in the same transaction as the independent approval. |
| L7 | The revoke targets `partner_deal_snapshot(deals)` (guarded). |
| L8 | `sec_cron_secret_to_vault` is not executable by `service_role`; run it in the SQL editor. Lovable may regenerate its managed cron jobs with a plaintext secret: check `cron.job` and run the function again after such a change. |
| L9 | Partner API and mobile API 400 errors keep the `{ path, message }` shape and the zod 3 wording (`src/lib/zod-legacy.ts`); `request_buyer_release` re-checks `frozen` under the lock. |

### Merge with PR #3 (23 Dec 2026)
| Item | Result |
|---|---|
| Migrations | Regenerated as journal idx 42–45: `0042_0054_sec_money_races`, `0043_0055_sec_identity_and_grants`, `0044_0056_sec_audit_integrity`, `0045_0057_sec_four_eyes_limits_cleanup`. Apply order on the hosted database: 0050, 0051, 0052, 0053 (PR #3), then 0054, 0055, 0056, 0057. |
| `finance_append_record` | 0057 keeps 0050's `compliance_settings_proposal` (kind and the platform_settings branch) and adds the fee, settlement and refund proposals; the kind constraint uses 0050's NOT VALID technique. |
| `run_auto_release` | 0054 keeps 0051's `aml_deal_auto_release_blocked` skip and runs each deal in its own sub-transaction (a failing deal is logged and skipped, the run continues). 0051's guard on automatic releases now matches the retry keys too (`LIKE '%-RELEASE-AUTO%'`); releases without an actor were already covered. |
| Cancel | One function, `aml_cancel_pending_deal(deal, actor, refund_key, note, staff default false)`: deal and funding rows locked, payment in progress refuses ("Funding in progress…"), staff mode refuses any recorded payment, AML-frozen refund returns `refund_frozen` with the deal unchanged, otherwise cancel + one refund per confirmed funding. `cancel_unfunded_deal` is dropped. Party, staff and partner cancels all use it through `cancelUnfundedDeal`. |
| Identity | `nationality_code` is locked with the other identity fields once verified, is in the member's column grant while editable, and the nationality select is disabled on the form once verified. 0051's rescreen trigger is unchanged. PR #3's server-only KYC review trigger and this branch's removal of the browser KYC policies both stay; staff review uses PR #3's `staffReviewKycDocument` (this branch's duplicate was removed). |
| Refund vs release (QA R4-Lb2) | Settlement moves a deal out of `pending_funding` only from `pending_funding` (whole deal and upfront milestones); a confirmed payment that finds the deal closed is recorded and sent to a refund review. `cancelled` and `refunded` are final in the database (`sec_terminal_deal_status`), and a refund on a closed deal leaves its status unchanged. A whole-deal release is refused while a non-failed whole-deal refund exists, or on a cancelled, refunded or rejected deal, except the release of the same dispute decision (`sec_guard_release_vs_refund`). Tests: R4-Lb2 port and QA's c1/c2/c3 two-session scenarios on real PostgreSQL. |
| New tables | `sec_rate_limit_events`, `sec_staff_sessions`, `sec_audit_secret` get 0053's restrictive staff policy (they have no permissive policy: service only). |
| AML names | Optional tightening done: an article-stripped form is compared only against an article-less token, both with 4+ letters, and counts only as an exact stem (similarity ≥ 0.97, or the same consonant skeleton across scripts). Alotaibi = Al-Otaibi, Aleksandr ≈ Alexander and Aliyev ≈ Aliev still match; Almeida ≈ Medina and Alfonso ≈ Fonseca no longer match through the article. An identical stem (Alford = Ford) still matches, like Elmira ≈ Mira. The pre-filter mirrors the rule: QA4 differential 0 differences (7,200 subjects, 8,013 name matches, 536 strong; 40 multi-subject calls; 30,000 near-threshold pairs). Calibration unchanged. |
| zod 4 | The AML currency map uses `z.partialRecord` (zod 4 records with enum keys are exhaustive). |

### Final QA (23 Dec 2026)
| Item | Fix |
|---|---|
| L1 refused proposal shown as "needs migration" | Only a missing function (`PGRST202` / `42883`) or a `finance_records_kind_check` violation (`23514`) shows the migration notice; every other database refusal is shown as written (`proposalErrorMessage`). |
| L2 auto-release after a freeze | `run_auto_release` re-checks `status = 'delivered' and not frozen and auto_release_enabled` under the deal row lock for every deal (auction deals too) and skips the deal otherwise. A new guard (`sec_guard_auto_release_frozen`, 0054) refuses any release without an actor (auto-release run, milestone auto-release, retention release) while the deal is frozen, reading the deal row FOR SHARE, so a freeze being committed wins. QA's two-session repro: `auto-release started=0`, no release. |

### Not fixed here (listed for follow-up)
F-17 antivirus scanning and server-side content sniffing; F-18 DNS-resolution check for partner webhooks; F-22 CAPTCHA and IP rate limits on public forms; F-24 longer deal references; F-25 credential AAD and key versioning; F-26 contracted FX source; F-27 `.env` is tracked (publishable values only; untracking it could break the Lovable build) and `main.dart.js` is committed; F-28 journal reconciliation for the older untracked migrations; column encryption of `id_number` / `iban`.

## Install Insight on the phone — temporary home-screen web app (23 Dec 2026, branch `feat/add-to-home-screen`)

Founder request: until the native iOS app exists, customers can add the site to their home screen so it opens like an app. **Temporary**: remove the popup and the menu entry (keep the manifest and icons) when the iOS app ships. Presentation only: no database writes, no migrations, no money, auth or AML change.

### What was added
| Item | Details |
|---|---|
| Manifest | `public/manifest.webmanifest`: name/short_name «Insight», `start_url` `/dashboard` (signed out → existing redirect to `/auth`), `scope` `/`, `display: standalone`, `theme_color` `#0C2A22` (brand-strong, matches the app's top strip), `background_color` `#F6FAF8` (background token), `lang: ar`, `dir: auto` (the app still switches language and direction at runtime). Icons: existing `brand/icon-192.png` and `icon-512.png` (`any`) plus maskable 192/512 generated with ImageMagick from the existing `brand/insight-mark.png` (no new logo). |
| Head tags (`__root.tsx`) | `<link rel="manifest">`, opaque 180×180 `apple-touch-icon` (`brand/app/apple-touch-icon-180.png`, made from the existing `icon-512.png`; iOS paints transparent corners black, the old icon had them), `apple-mobile-web-app-capable`, `mobile-web-app-capable`, `apple-mobile-web-app-title` «Insight», `apple-mobile-web-app-status-bar-style: default` (content always starts below the status bar on every page), `viewport-fit=cover`. All new icons together: 5.3 KB. |
| Popup `InstallAppPrompt` | Radix bottom sheet in the customer shell (focus trap, Esc, aria title/description, RTL), bilingual, brand fonts. Variants: iOS Safari (inline Share icon → «إضافة إلى الشاشة الرئيسية» → «إضافة», arrow to the bottom bar on iPhone / top on iPad), Chrome on iOS (same flow from Chrome's Share button, Safari fallback line), Edge/Firefox/other iOS («الأسهل في Safari: افتح الموقع فيه ثم:» + copy link), in-app browsers (Instagram, Snapchat, WhatsApp, X, TikTok, LinkedIn, Facebook, unnamed webviews: open in Safari/Chrome first + copy link), Android Chrome («تثبيت» button calling `prompt()` when Chrome fired `beforeinstallprompt`, otherwise menu ⋮ → «تثبيت التطبيق» / «إضافة إلى الشاشة الرئيسية»), other Android browsers such as Samsung Internet and Edge (same button when offered; menu steps that say «قائمة المتصفح», never "Chrome"). Buttons: «لاحقاً» and «لا تظهرها مجدداً». The header and buttons stay pinned while the steps scroll, so iPhone landscape keeps the buttons visible. |
| Account menu | «تثبيت التطبيق على الجوال» above Settings in the customer menu; phones/tablets only, hidden when running installed; opens the same instructions on demand (single «تم» button). |
| Standalone polish | `env(safe-area-inset-*)` now active: app top strip, auth and public headers clear the status bar; the floating phone tab bar sits above the home indicator; body side padding for landscape notches. In the installed app a plain click on a link to another site opens the browser instead of replacing the app window (`startStandaloneLinkHandling`). |

### When the popup opens by itself (`autoShowDecision`, `src/lib/install-app.ts`)
All must hold: phone or tablet (iPadOS "desktop site" detected by touch points) · not already installed (`display-mode: standalone/fullscreen/minimal-ui`, `navigator.standalone`, TWA referrer) · signed-in customer (never staff; the console never mounts it) · on `/dashboard`, 1.5 s after landing (so the welcome story or a saved invitation link takes over first) and not while the welcome story is still due · localStorage works · per-user state on this device allows it:
- nothing stored for this user on this device → first registration/sign-in here → show;
- shown but never answered (page closed) → show again next visit, until 5 shows went unanswered (`shownCount` minus snoozes);
- landing from a payment redirect with a `?payment=` marker (an unverified card return goes to `/dashboard?payment=unverified`) → not on that landing;
- «لاحقاً», Close (X), Esc or tapping outside → 7-day snooze; after the 3rd snooze it never opens by itself again;
- «لا تظهرها مجدداً» / "Don't show again", or installed via the Install button / `appinstalled` → never again. («تم» appears only in the menu version, where it just closes.)
Never over checkout/payment (`/pay`, `/checkout`), KYC upload (`/verification`), `/auth/*`, MFA (MfaGate renders before the shell), `/welcome`, `/invite`, `/d`, or the staff console. State key: `insight.install-app.v1.<user id>` (localStorage, every access in try/catch). No profile or notification field exists for this, so nothing is stored server-side.

### No service worker (deliberate)
Chrome's current installability criteria (web.dev "What does it take to be installable?", updated Sep 2024) need HTTPS, a manifest with name, 192/512 icons, `start_url` and `display`, plus some user engagement (a tap and about 30 s on the page). No service worker is required, and install from Chrome's menu has worked without one since Chrome 108. So none was added and nothing is cached: money, deal and account pages are always fetched live. If a future Chrome needs one again for the Install button, the menu path still works. Any service worker added later must be network-only pass-through and must never cache authenticated responses.

### Limitations
- **iOS has no programmatic install.** Safari offers no install prompt or API, so the popup can only explain the steps. Since iOS 26, Safari's default compact layout hides Share behind «•••»; the first step says so.
- **iOS keeps separate storage for the home-screen app.** It does not share cookies or localStorage with Safari, so **the user may need to sign in once inside the installed app**. The popup says so. Language choice, welcome story and member inactivity timer also start fresh there. On Android the installed app shares Chrome's storage.
- Chrome on iOS (16.4+) adds to the Home Screen from its own Share menu (Chrome release, July 2023). Edge and Firefox on iOS are not confirmed, so they get «الأسهل في Safari: افتح الموقع فيه ثم:».
- `beforeinstallprompt` exists only in Chromium browsers on Android (Chrome, Edge, Samsung). It is captured at app start and Chrome's own mini-infobar is suppressed in favour of the popup's button. Without it the menu steps are shown.
- State is per browser and device. Clearing site data resets it, and existing customers see the popup once on each phone at their next visit to the home page. In Safari private mode the popup never opens by itself (it could not remember the dismissal); the menu entry still works.
- No push notifications and no offline mode (nothing is promised in the copy).
- Card payments with 3-D Secure inside the installed app leave the app's scope during the bank step. This is not tested on a real device; if it misbehaves, pay from Safari or Chrome. Payment logic is unchanged (only the unverified-return target gained the `?payment=unverified` query).
- Follow-up (QA item 6): fixed bottom bars (deal-page action bar, pay-page sticky bar) do not add `env(safe-area-inset-left/right)`, so a landscape notch can overlap their edges; body padding does not reach fixed elements.
- Follow-up (QA item 7): Android tablets that request desktop sites send a desktop (X11 Linux) user agent and are treated as desktop (no popup, no menu entry); and a `beforeinstallprompt` fired before the app hydrates is missed (the menu steps still work).

### Verification
- Tests: `src/lib/install-app.test.ts` (36) + `src/components/site/InstallAppPrompt.test.tsx` (9, server render of iOS ar/en, Chrome iOS, Edge/Firefox iOS, in-app, Android with and without the Install button incl. Samsung/Edge wording, menu mode, pinned buttons) + `src/lib/payment-return-route.test.ts` (3, the real route handler with the provider check faked). Full suite after the QA fixes: **730 passed, 14 skipped** (84 files + 1 skipped; main had 682 passed). `tsc --noEmit` clean.
- `vite build` OK. `.output/public` contains the manifest (`application/manifest+json`) and all icons. The SSR bundle contains the head tags.
- Screenshots (`screens/`, not committed): the real `InstallAppPrompt` in a temporary harness with fictional data, at iPhone 390×844 and Android 412×915, Arabic and English, using Playwright with mobile user agents. The same run checked focus inside the sheet, Tab trapped, aria-labelledby, Esc stored as one snooze, no reopen during the snooze or after «لا تظهرها مجدداً», and never on desktop. A real signed-in dashboard on a physical phone is **not** verified (no test sign-in available).
- Manual check on devices: sign in on an iPhone in Safari, land on Home, and the sheet appears after about 1.5 s. Follow the steps, open the home-screen icon, sign in once and check the top strip and tab bar clear the notch and home indicator. On Android Chrome, after a tap and about 30 s on the site, the «تثبيت» button opens Chrome's install dialog.
