# Acceptance Criteria and End-to-End Scenarios

## Core acceptance criteria

### AC-AUTH-01

Given an active verified user with valid credentials, when login and MFA succeed, then the user enters only authorized tenant/scope; failed attempts are rate-limited and audited.

### AC-AUTH-02

Given a prospective shop owner on SCR-AUTH-02 (/register), when submitting valid shop name, owner name, email and/or phone, password, and accepted terms, a new registration atomically creates one Merchant and one pending OWNER and issues expiring single-use verification for the submitted contacts. A valid token activates the account and records a verification timestamp. The public response and screen for the same inputs are identical when a contact already belongs to an account, with a sign-in link at every step. Existing contacts never create a second shop or owner. Invalid inputs, unaccepted terms, expired or consumed tokens and rate-limit violations have actionable errors.

### AC-AUTH-05

Given an active user on Ship Dễ, when setting up MFA with fresh primary authentication, then a 10-minute expiring TOTP factor is provisioned and secret encrypted at rest; when verified with a valid non-replayed TOTP, exactly one active factor and 10 single-use recovery codes are issued, and session carries MFA assurance metadata; when an enrolled user logs in, MFA_REQUIRED is returned with an opaque 5-minute challenge; owners without MFA receive MFA_ENROLLMENT_REQUIRED with a bounded setup token; authorized administrators can reset another user's factor with mandatory reason and idempotency, revoking all target sessions and logging immutable audit records.

### AC-USR-01

Given an owner, when inviting an operator with one warehouse/account scope, then the invite can be accepted and the operator cannot access another warehouse/account.

### AC-AVL-01

Given valid shipment inputs, when carriers respond supported/rejected/timeout, then UI shows AVAILABLE/UNSUPPORTED/UNKNOWN_ERROR respectively and never converts timeout to unsupported.

### AC-QTE-01

Given at least two available quotes, when displayed, then all fee components, total, VAT state, SLA and expiry are normalized and raw snapshots remain traceable.

### AC-SEL-01

Given eligible options, when recommendation runs, then cheapest uses total fee, fastest uses comparable SLA, balanced exposes score, and manual override is recorded.

### AC-SHP-01

Given a valid selected quote, when create times out after reaching the carrier, then Ship Dễ reconciles by client reference and produces at most one waybill.

### AC-LBL-01

Given a created shipment, when label is printed and the shipment is cancelled/switched, then the old label is marked invalid and cannot be used in normal operations.

### AC-TRK-01

Given duplicate/out-of-order/unknown tracking events, when ingested, then raw events are preserved, duplicates do not duplicate transition, order is handled and unknown status is not guessed.

### AC-EXC-01

Given a delivery failure, when an authorized user requests redelivery twice with the same idempotency key, then only one external action is recorded; unsupported API produces a manual checklist.

### AC-RET-01

Given an expected return, when scanned twice, then the second receipt is blocked; direct evidence is linked to actor, server time, waybill and original hash.

### AC-RATE-01

Given a draft rate authored by A, when A tries to approve it, then approval is denied; reviewer B may approve after source and simulator validation.

### AC-AUD-01

Given matched, source-only, carrier-only, ambiguous and incomplete records, when audit runs, then each has exactly one processing status and zero-to-many separate findings with lineage.

### AC-BNK-01

Given one bank transaction allocated across multiple batches, when allocations exceed the transaction, then confirmation is rejected; exact-reference and suggestion states are distinguishable.

### AC-CLM-01

Given complete evidence and verified policy, when auto-submit is disabled, then claim waits for confirmation; when enabled within limit it submits once; expired/incomplete claims never auto-submit.

## End-to-end scenarios

### E2E-01 Happy shipping

Register → shop/warehouse → carrier → order → serviceability → quote → select → create → label → pickup → tracking → delivered → statement → clean audit.

### E2E-02 No carrier option

Invalid/unsupported route → show reasons → edit ward/parcel → retry without re-entry → obtain option or save manual draft.

### E2E-03 Partial carrier incident

GHN timeout while GHTK succeeds → display GHTK option and GHN unknown incident → selection/create proceeds without global outage.

### E2E-04 Unknown create outcome

Create timeout → command unknown → remote lookup finds waybill → one local shipment confirmed; no second create.

### E2E-05 Delivery rescue

Delivery failure webhook → exception priority → CS notes → redelivery → delivered → rescue metric.

### E2E-06 Return issue

Returning → expected queue → scan → damage evidence → case → claim package.

### E2E-07 Fee discrepancy

Approved contract → statement fee higher → matched processing status plus fee finding → internal verify → claim → carrier accepts → bank recovery.

### E2E-08 Missing COD

Source-only delivered order progresses through A/B/C → account threshold checked → overdue suspicion → case; no early false alert.

### E2E-09 Bank many-to-many

Two transactions fund one batch and one transaction funds another batch → allocations confirmed → batch statuses full/short as calculated.

### E2E-10 Tenant attack

User changes resource UUID to another tenant → backend returns not-found/forbidden without leaking metadata; event audited.
