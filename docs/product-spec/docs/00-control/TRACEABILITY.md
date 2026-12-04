# Traceability

## Identifier prefixes

| Prefix | Type                  |
| ------ | --------------------- |
| FEAT   | Feature               |
| UC     | Use case              |
| BR     | Business rule         |
| SCR    | Screen                |
| API    | REST endpoint         |
| EVT    | Event                 |
| ENT    | Entity                |
| ST     | State machine         |
| AC     | Acceptance criterion  |
| TEST   | Test                  |
| EPIC   | Delivery epic         |
| ADR    | Architecture decision |

## Initial traceability

| Feature      | Use case   | Rule       | Screen       | API/Job              | Entity                 | State        | Acceptance | Epic        |
| ------------ | ---------- | ---------- | ------------ | -------------------- | ---------------------- | ------------ | ---------- | ----------- |
| FEAT-AUTH    | UC-AUTH-01 | BR-SEC-01  | SCR-AUTH-01  | API-AUTH-LOGIN       | ENT-USER               | ST-USER      | AC-AUTH-01 | EPIC-FND    |
| FEAT-AUTH-01 | UC-AUTH-02 | BR-AUTH-01 | SCR-AUTH-02  | API-AUTH-REGISTER    | ENT-MERCHANT, ENT-USER | ST-USER      | AC-AUTH-02 | EPIC-FND    |
| FEAT-AUTH-03 | UC-AUTH-01 | BR-AUTH-02, BR-AUTH-05, BR-AUTH-06, BR-AUTH-09, BR-AUTH-11, BR-AUTH-12, BR-AUTH-13 | SCR-AUTH-01 | API-AUTH-LOGIN, API-AUTH-LOGIN-OTP-REQUEST, API-AUTH-LOGIN-OTP-VERIFY | ENT-USER, ENT-DEVICE-SESSION, ENT-VERIFICATION-TOKEN | ST-USER | AC-AUTH-01 | EPIC-FND |
| FEAT-AUTH-05 | UC-AUTH-03 | BR-AUTH-14, BR-AUTH-15, BR-AUTH-16, BR-AUTH-17, BR-AUTH-18, BR-AUTH-19 | SCR-AUTH-01, SCR-AUTH-03, SCR-USR-01 (Slice B2 admin reset) | API-AUTH-MFA-STATUS, API-AUTH-MFA-SETUP, API-AUTH-MFA-SETUP-VERIFY, API-AUTH-MFA-CHALLENGE-VERIFY, API-AUTH-MFA-RECOVERY-VERIFY, API-AUTH-MFA-RECOVERY-REGENERATE, API-AUTH-MFA-ADMIN-RESET | ENT-USER, ENT-DEVICE-SESSION, ENT-MFA-FACTOR, ENT-MFA-RECOVERY-CODE, ENT-MFA-CHALLENGE | ST-USER | AC-AUTH-05, AC-AUTH-05-25 (Slice B2) | EPIC-FND |
| FEAT-USR     | UC-USR-01  | BR-RBAC-01 | SCR-USR-01   | API-USR              | ENT-USER, ENT-ROLE     | ST-INVITE    | AC-USR-01  | EPIC-FND    |
| FEAT-ADR-01  | UC-SHIP-01 | BR-ADR-01  | SCR-ORD-02 (Slice B picker) | POST /addresses/normalize/preview; CLI address-reference | ENT-ADDRESS | — | AC-ADR-01-01…08 (Slice A1), AC-ADR-01-11 (Slice A3), AC-ADR-01-12 (Slice B) | EPIC-ORDER |
| FEAT-AVL     | UC-SHIP-01 | BR-AVL-01  | SCR-QUOTE-01 | API-AVL              | ENT-QUOTE-REQUEST      | ST-QUOTE     | AC-AVL-01  | EPIC-QUOTE  |
| FEAT-QTE     | UC-SHIP-01 | BR-QTE-01  | SCR-QUOTE-01 | API-QUOTES           | ENT-QUOTE              | ST-QUOTE     | AC-QTE-01  | EPIC-QUOTE  |
| FEAT-SEL     | UC-SHIP-02 | BR-SEL-01  | SCR-QUOTE-01 | API-RECOMMEND        | ENT-ROUTING-DECISION   | ST-QUOTE     | AC-SEL-01  | EPIC-QUOTE  |
| FEAT-SHP     | UC-SHIP-03 | BR-IDEM-01 | SCR-SHIP-01  | API-SHIPMENT-CREATE  | ENT-SHIPMENT           | ST-SHIPMENT  | AC-SHP-01  | EPIC-SHIP   |
| FEAT-LBL     | UC-SHIP-04 | BR-LBL-01  | SCR-LABEL-01 | API-LABEL            | ENT-LABEL              | ST-SHIPMENT  | AC-LBL-01  | EPIC-SHIP   |
| FEAT-TRK     | UC-TRK-01  | BR-TRK-01  | SCR-TRACK-01 | JOB-TRACK, EVT-TRACK | ENT-TRACK-EVENT        | ST-SHIPMENT  | AC-TRK-01  | EPIC-TRACK  |
| FEAT-TRK-03  | UC-TRK-01  | BR-TRK-03  | —            | GET /tracking/status-mappings/resolve | ENT-TRACK-EVENT | ST-SHIPMENT | AC-TRK-03-01…08 (Slice A1) | EPIC-TRACK |
| FEAT-EXC     | UC-EXC-01  | BR-EXC-01  | SCR-EXC-01   | API-REDELIVER        | ENT-EXCEPTION          | ST-EXCEPTION | AC-EXC-01  | EPIC-TRACK  |
| FEAT-RET     | UC-RET-01  | BR-RET-01  | SCR-RET-01   | API-RETURN-RECEIPT   | ENT-RETURN-RECEIPT     | ST-RETURN    | AC-RET-01  | EPIC-RETURN |
| FEAT-RATE    | UC-RATE-01 | BR-RATE-01 | SCR-RATE-01  | API-RATE             | ENT-RATE-VERSION       | ST-APPROVAL  | AC-RATE-01 | EPIC-AUDIT  |
| FEAT-AUD     | UC-AUD-01  | BR-AUD-01  | SCR-AUD-01   | JOB-RECONCILE        | ENT-FINDING            | ST-RUN       | AC-AUD-01  | EPIC-AUDIT  |
| FEAT-BNK     | UC-BNK-01  | BR-BNK-01  | SCR-BATCH-01 | API-BANK-ALLOC       | ENT-BANK-ALLOCATION    | ST-BATCH     | AC-BNK-01  | EPIC-AUDIT  |
| FEAT-CLM     | UC-CLM-01  | BR-CLM-01  | SCR-CASE-01  | API-CLAIM            | ENT-CLAIM              | ST-CASE      | AC-CLM-01  | EPIC-CLAIM  |
| FEAT-IMP-01  | UC-AUD-01  | ADR-005, ADR-007 | SCR-IMPORT-01 | POST /raw-imports, GET /raw-imports, GET /raw-imports/{id}, GET /raw-imports/{id}/content | ENT-SOURCE-FILE | ST-IMPORT | AC-IMP-01-01…08 (Slice A1), AC-IMP-01-09…12 (Slice A2) | EPIC-AUDIT |
| FEAT-MAT-01  | UC-AUD-01  | BR-AUD-03, BR-BIL-01, D1–D7 (FEAT-MAT-01.md) | — (Slice B) | GET /waybill-matches | ENT-SHIPMENT, ENT-CARRIER-ACCOUNT | ST-PROCESSING (FEAT-MAT-04) | AC-MAT-01-01…06 (Slice A1) | EPIC-AUDIT |
| FEAT-MAT-02  | UC-AUD-01  | BR-AUD-03, D1–D5 (FEAT-MAT-02.md) | — (Slice A2/B) | GET /waybill-matches?source_order_id | ENT-SHIPMENT, ENT-CARRIER-ACCOUNT | ST-PROCESSING (FEAT-MAT-04) | AC-MAT-02-01…05 (Slice A1) | EPIC-AUDIT |
| FEAT-COM-02  | —          | D1–D17 (FEAT-COM-02.md) | SCR-WH-01 (warehouses tab Slice B1; branches tab Slice B3) | GET /warehouses?page,limit,sort,status; GET /branches?page,limit,sort,status; GET /users?page,limit,sort,role,status,search | ENT-WAREHOUSE, ENT-BRANCH, ENT-USER | — | AC-COM-02-01…06 (Slice A1); AC-COM-02-10 Branches (Slice A3a), Users (Slice A3b); AC-COM-02-11 Warehouses (Slice B1); AC-COM-02-11 Branches (Slice B3) | EPIC-FND |
| FEAT-COM-03  | —          | BR-COM03-01…11, BR-SCOPE-03 | SCR-USR-01 (Slice B) | POST /bulk-actions | ENT-USER, ENT-BRANCH, ENT-WAREHOUSE | ST-USER | AC-COM-03-01…14 (Slices A1, A2, A3, A4) | EPIC-FND |
| FEAT-SET-01  | —          | Missing-statement milestones A–C (BUSINESS-RULES-DECISION-TABLES) | SCR-RATE-01 (Slice B) | GET /policies/settlement, POST /policies/settlement, GET /policies/settlement/{id}, POST /policies/settlement/{id}/submit, POST /policies/settlement/{id}/approve, POST /policies/settlement/{id}/reject | ENT-SETTLEMENT-POLICY-VERSION | — | AC-SET-01-01…06 (Slice A1), AC-SET-01-07…12 (Slice A2) | EPIC-RULE |
| FEAT-COM-06  | —          | BR-COM06-01…05, BR-IDEM-02 | SCR-RET-01 (Slice B1 return evidence) | POST /attachments/upload | ENT-ATTACHMENT | — | AC-COM-06-01…06 (Slice A1), AC-COM-06-26 (Slice B1) | EPIC-FND |
| FEAT-RET-04  | UC-RET-01  | BR-COM06-02, BR-IDEM-02, D1–D6 (FEAT-RET-04.md) | SCR-RET-01 (Slice B) | POST /returns/{return_id}/direct-evidence | ENT-RETURN-RECEIPT, ENT-ATTACHMENT | ST-RETURN | AC-RET-04-01…08 (Slice A1) | EPIC-RETURN |
| FEAT-COM-07  | —          | BR-AUTH-09, BR-AUTH-19, DEC-016 | SCR-WH-01, SCR-AUDIT-01 | GET /branches/{id}/activity | ENT-AUDIT-EVENT | — | AC-COM-07-01…09 (Slice A1), AC-COM-07-10…12 (Slice B) | EPIC-FND |
| FEAT-COM-04  | —          | D-B1-1–D-B1-7 (FEAT-COM-04.md) | SCR-IMPORT-01 (Slice B1a) | POST /imports/upload | ENT-IMPORT | ST-IMPORT | COM-04-01…06 (Slice A1a), AC-COM-04-10c (Slice B1a) | EPIC-FND |
| FEAT-COM-08  | —          | —          | Shared screen contract | GET/PUT/DELETE /drafts/{form_key} | ENT-FORM-DRAFT | — | AC-COM-08-01…08 (Slice A1), AC-COM-08-11 (Slice A2) | EPIC-FND |
| FEAT-COM-09  | UC-USR-01  | BR-IDEM-02, DEC-005, DEC-007 | SCR-COM-09, SCR-COM-09-JOBS | API-NOTIFICATIONS, API-NOTIFICATION-DELIVERIES, API-NOTIFICATION-REDELIVER, JOB-NOTIFICATION-DISPATCH | ENT-NOTIFICATION, ENT-NOTIFICATION-CHANNEL-DELIVERY | ST-NOTIFICATION | AC-COM-09-01…16 | EPIC-REPORT |
| FEAT-CAR-01  | UC-CAR-01  | BR-CAR-01, BR-CAR-02, BR-CAR-03, BR-CAR-04, BR-CAR-05, BR-CAR-06, BR-CAR-07, BR-CAR-08, BR-CAR-09 | SCR-CAR-01 | API-CARRIER-CATALOG-LIST, API-CARRIER-CATALOG-DETAIL, API-CARRIER-CATALOG-STATUSES, API-CARRIER-CATALOG-FEES, API-CARRIER-CATALOG-COMPATIBILITY | ENT-CARRIER, ENT-CARRIER-SERVICE, ENT-CANONICAL-STATUS, ENT-FEE-COMPONENT, ENT-CATALOG-COMPATIBILITY-MAPPING | ST-SHIPMENT, ST-CARRIER-ACCOUNT | AC-CAR-01-01 .. AC-CAR-01-12 | EPIC-CAR |
| FEAT-CAR-06  | —          | D1–D10 (FEAT-CAR-06.md), BR-CAR-06 | SCR-CAR-01 (Slice B, /settings/carriers/capabilities) | GET /carrier-capabilities | ENT-CARRIER-CAPABILITY | — | AC-CAR-06-01…05 (Slice A1), AC-CAR-06-06…07 (Slice A2), AC-CAR-06-08…09 (Slice B, stubbed transport) | EPIC-CAR |
| FEAT-SUP-01  | UC-SUP-01, UC-SUP-02 | BR-SUP-01, BR-SUP-02, BR-IDEM-01 | SCR-SUP-02, SCR-SUP-03 (Slice B1) | POST/GET /support/requests, GET /support/requests/{id}, POST/GET /support/requests/{id}/replies | ENT-SUP-01 (SupportRequest), ENT-SUP-02 (SupportReply) | ST-SUP-01 | AC-SUP-01…06, 10, 13 (Slices A1–A2, partial), AC-SUP-02, 03, 11 UI parts (Slice B1) | EPIC-FND |
| FEAT-SRC-01  | UC-SHIP-01 | BR-IDEM-01, BR-ADR-01 | SCR-ORD-01, SCR-ORD-02 | API-ORDERS-CREATE, API-ORDERS-GET, API-ORDERS-LIST | ENT-SOURCE-ORDER, ENT-ORDER-ITEM, ENT-PARCEL | N/A | AC-SRC-01-01 .. AC-SRC-01-12 | EPIC-ORDER |
| FEAT-SRC-02  | UC-SHIP-01 | BR-IDEM-01 | N/A | API-ORDERS-INGEST | ENT-SOURCE-ORDER, ENT-ORDER-INGESTION | N/A | AC-SRC-02-01 .. AC-SRC-02-08 | EPIC-ORDER |
| FEAT-SRC-03  | UC-SHIP-01 | —          | SCR-ORD-02 | API-ORDERS-VALIDATE, API-ORDERS-CREATE | ENT-SOURCE-ORDER | N/A | AC-SRC-03-01 .. AC-SRC-03-09 | EPIC-ORDER |
| FEAT-IMP-05  | —          | BR-BNK-01, BR-BNK-04, D1–D11 (FEAT-IMP-05.md) | SCR-IMPORT-01 (Slice B) | POST /bank-statements/imports | ENT-BANK-STATEMENT-IMPORT, ENT-BANK-STATEMENT-IMPORT-LINE | Import (STAGED, BLOCKED) | AC-IMP-05-01…06 (Slice A1) | EPIC-IMPORT |
| FEAT-BNK-01  | UC-BNK-01  | BR-BNK-01, D1–D11 (FEAT-BNK-01.md) | SCR-BATCH-01 (Slice B) | POST /bank-statements/imports/{import_id}/exact-matches | ENT-BANK-REFERENCE-MATCH | Exact-reference link (MATCHED, ALREADY_MATCHED, AMBIGUOUS, NO_MATCH) | AC-BNK-01-01…06 (Slice A1) | EPIC-AUDIT |
| FEAT-SHP-01  | UC-SHIP-03 | BR-IDEM-01, BR-SHP-01, D1–D13 (FEAT-SHP-01.md) | SCR-SHIP-01 (Slice B, draft section) | API-SHIPMENT-DRAFT-CREATE, API-SHIPMENT-DRAFT-GET, API-SHIPMENT-DRAFT-UPDATE, API-SHIPMENT-DRAFT-VERSIONS, API-SHIPMENT-DRAFT-DISCARD, API-SHIPMENT-DRAFT-LIST | ENT-SHIPMENT-DRAFT, ENT-SHIPMENT-DRAFT-VERSION | ST-SHIPMENT | AC-SHP-01-01 .. AC-SHP-01-09 (AC-09 Slice B, contract-checked stubs + API supertests, D13i) | EPIC-SHIP |
| FEAT-BNK-03  | UC-BNK-01  | BR-BNK-02, BR-BNK-03, BR-BNK-04, D1–D10 (FEAT-BNK-03.md) | SCR-BATCH-01 (Slice B) | POST /bank-allocations | ENT-BANK-ALLOCATION, ENT-BANK-STATEMENT-IMPORT-LINE, ENT-CARRIER-STATEMENT-IMPORT | Allocation (confirmed) | AC-BNK-03-01…06 (Slice A1) | EPIC-AUDIT  |
| FEAT-SHP-02  | UC-SHIP-03 | BR-IDEM-01, BR-IDEM-02, BR-SHP-01 | SCR-SHIP-01 | API-SHIPMENT-CREATE-FROM-DRAFT | ENT-SHIPMENT-CREATE-COMMAND, ENT-SHIPMENT-DRAFT | ST-SHIPMENT | AC-SHP-02-01 .. AC-SHP-02-10 | EPIC-SHIP |
| FEAT-SHP-03  | UC-SHIP-03 | BR-IDEM-01, BR-IDEM-02 | N/A (Slice B: order list bulk action) | API-SHIPMENT-BULK-CREATE | ENT-SHIPMENT-BULK-CREATE-BATCH, ENT-SHIPMENT-CREATE-COMMAND | ST-SHIPMENT | AC-SHP-03-01 .. AC-SHP-03-06 | EPIC-SHIP |
| FEAT-SHP-05  | UC-SHIP-03 | BR-SHP-01, BR-SHP-02, BR-QTE-02 | SCR-SHIP-01 | API-SHIPMENT-UPDATE | ENT-SHIPMENT-UPDATE-COMMAND, ENT-SHIPMENT-DRAFT-VERSION | ST-SHIPMENT | AC-SHP-05-01 .. AC-SHP-05-10 | EPIC-SHIP |
| FEAT-CAR-02  | —          | BR-AUTH-18, BR-AVL-01, BR-AVL-02 | SCR-CAR-01 | GET /carrier-accounts, POST /carrier-accounts | — | ST-CARRIER-ACCOUNT | AC-CAR-02-01…05 (Slice A1), AC-CAR-02-13…14 (Slice B, stubbed transport) | EPIC-CAR |
| FEAT-CAR-03 | UC-SHIP-01 (consumer) | BR-AUTH-18, BR-EXC-02 | SCR-CAR-01 | PUT /carrier-accounts/{id}/permission-profile | CarrierAccount, AuditLog | ST-CARRIER-ACCOUNT | AC-CAR-03-01…03 (Slice A1) | EPIC-CAR |
| FEAT-QTE-01  | UC-SHIP-01 | BR-AVL-01, BR-AVL-02 | SCR-QUOTE-01 (Slice B) | POST /shipping-options/live-quotes | ENT-QUOTE | ST-QUOTE | AC-QTE-01-01…09 (Slice A1) | EPIC-QUOTE |
| FEAT-SEL-01  | UC-SHIP-02 | BR-SEL-01, BR-SEL-03, D1–D6 (FEAT-SEL-01.md) | SCR-QUOTE-01 (Slice B) | POST /shipping-options/comparison | ENT-QUOTE | ST-QUOTE | AC-SEL-01-01…07 (Slice A1) | EPIC-QUOTE |
| FEAT-CAR-04  | —          | BR-AVL-02, D1–D9 (FEAT-CAR-04.md) | SCR-CAR-01 (Slice B, accounts tab) | POST /carrier-accounts/{id}/test; connect-queue consumer (Slice A2) | — | ST-CARRIER-ACCOUNT | AC-CAR-04-01…07 (Slice A1), AC-CAR-04-08 (Slice A2), AC-CAR-04-09 (Slice B, stubbed transport) | EPIC-CAR |
| FEAT-CAR-05  | —          | BR-AUTH-18 | SCR-CAR-01 | POST /carrier-accounts/{id}/credential/rotate, POST /carrier-accounts/{id}/credential/revoke | — | ST-CARRIER-ACCOUNT | AC-CAR-05-01…05 (Slice A1) | EPIC-CAR |
| FEAT-ADR-02  | UC-SHIP-01 | BR-ADR-01, D1–D9 (FEAT-ADR-02.md) | — | GET /carrier-address-mappings/resolve; operator snapshot import CLI (Slice A2) | ENT-CARRIER-ADDRESS-MAPPING | — | AC-ADR-02-01…07 (Slice A1), AC-ADR-02-08 (Slice A2) | EPIC-ORDER |
| FEAT-CAR-07  | —          | D1–D10 (FEAT-CAR-07.md) | SCR-CAR-01 (Slice B) | GET /carrier-health; GET /carrier-accounts health; outage and retention job (EVT-COM-09-04) | ENT-CARRIER-CALL-EVENT; ENT-CARRIER-OUTAGE-INCIDENT | — | AC-CAR-07-01…05 (Slice A1); AC-CAR-07-06…08 (Slice A2) | EPIC-CAR |
| FEAT-CAR-08  | —          | BR-AVL-02 | — | GET /carrier-isolation/circuits | — | — | AC-CAR-08-01…07 (Slice A1) | EPIC-CAR |
| FEAT-CAR-09  | —          | BR-AVL-02 | SCR-CAR-01 (Slice B, accounts tab checklist); SCR-SHIP-01 later | GET /carrier-accounts/{id}/fallback | — | ST-CARRIER-ACCOUNT | AC-CAR-09-01…06 (Slice A1), AC-CAR-09-07 (Slice B, unit + HTTP/PostgreSQL), AC-CAR-09-08 (Slice B, stubbed transport) | EPIC-CAR |
| FEAT-SET-02  | —          | BR-MIS-01, D1–D9 (FEAT-SET-02.md) | SCR-RATE-01 (Slice B) | GET /policies/settlement-thresholds, POST /policies/settlement-thresholds | ENT-SETTLEMENT-THRESHOLD-VERSION | — | AC-SET-02-01…07 (Slice A1) | EPIC-RULE |
| FEAT-CLP-01  | —          | BR-CLM-01 | SCR-RATE-01 `/reconciliation/rates/claims` (B1 read, B2 create) | GET /policies/claims, POST /policies/claims, GET /policies/claims/{id}, POST /policies/claims/{id}/submit, POST /policies/claims/{id}/approve, POST /policies/claims/{id}/reject | ENT-CLAIM-POLICY-VERSION | — | AC-CLP-01-01…06 (Slice A1), AC-CLP-01-07…09 (Slice B1), AC-CLP-01-10…15 (Slice A2) | EPIC-RULE |
| FEAT-CLM-01  | UC-CLM-01  | BR-CLM-01, D1–D8 (FEAT-CLM-01.md) | SCR-CASE-01 (Slice B) | GET /claims/deadline | ENT-CLAIM-POLICY-VERSION, ENT-CLAIM | — | AC-CLM-01-01…05 (Slice A1) | EPIC-CLAIM |
| FEAT-RATE-02 | UC-RATE-01 | BR-RATE-01, BR-RATE-02, D1–D9 (FEAT-RATE-02.md) | SCR-RATE-01 structured rules (Slice B1) | POST /rates/versions, GET /rates/versions/{id} | ENT-RATE-VERSION (RateContractVersion, RateRule) | ST-APPROVAL (DRAFT only in A1) | AC-RATE-02-01…06 (Slice A1) | EPIC-RULE |
| FEAT-RATE-03 | UC-RATE-01 | BR-RATE-01, D1–D8 (FEAT-RATE-03.md) | SCR-RATE-01 review actions (Slice B1) | POST /rates/versions/{id}/submit, POST /rates/versions/{id}/approve, POST /rates/versions/{id}/reject | ENT-RATE-VERSION (RateContractVersion review columns) | ST-APPROVAL (DRAFT, PENDING_REVIEW, APPROVED, REJECTED) | AC-RATE-03-01…05 (Slice A1) | EPIC-RULE |
| FEAT-TRK-02  | —          | BR-TRK-01, BR-TRK-02, BR-TRK-03, D1–D13 (FEAT-TRK-02.md) | — | — (scheduled job; GHN order detail adapter in A2; no route) | ENT-TRACK-EVENT, ENT-SHIPMENT | ST-SHIPMENT | AC-TRK-02-01…07 (Slice A1), AC-TRK-02-08…10 (Slice A2) | EPIC-TRACK |
| FEAT-RATE-05 | UC-RATE-01 | BR-RATE-01, BR-RATE-02, D1–D7 (FEAT-RATE-05.md) | SCR-RATE-01 simulator (Slice B1) | GET /rates/versions/{id}/simulation | ENT-RATE-VERSION (read only) | — | AC-RATE-05-01…06 (Slice A1) | EPIC-RULE |
| FEAT-IMP-04  | —          | BR-AUD-01, BR-AUD-02, D1–D20 (FEAT-IMP-04.md) | SCR-IMPORT-01 (Slice B) | POST, GET /carrier-statements/imports; GET /carrier-statements/imports/{import_id} and /lines | ENT-CARRIER-STATEMENT-IMPORT, ENT-CARRIER-STATEMENT-IMPORT-LINE | Import and audit run (STAGED, BLOCKED) | AC-IMP-04-01…06 (Slice A1), AC-IMP-04-07…12 (Slice A2) | EPIC-IMPORT |
| FEAT-IMP-02  | —          | BR-AUD-02, D1–D7 (FEAT-IMP-02.md) | SCR-IMPORT-01 (Slice B) | GET /carrier-statements/imports/{id}/validation | ENT-CARRIER-STATEMENT-IMPORT, ENT-CARRIER-STATEMENT-IMPORT-LINE | Import and audit run (STAGED, BLOCKED) | AC-IMP-02-01…05 (Slice A1) | EPIC-IMPORT |
| FEAT-AUD-04  | —          | BR-AUD-02, BR-AUD-04, D1–D9 (FEAT-AUD-04.md) | SCR-AUD-01 (Slice B) | POST /carrier-statements/imports/{id}/weight-findings | ENT-FINDING (weight_findings) | — | AC-AUD-04-01…05 (Slice A1) | EPIC-AUDIT |
| FEAT-AUD-01  | UC-AUD-01  | BR-AUD-02, BR-AUD-04, BR-RATE-01, BR-RATE-02, D1–D9 (FEAT-AUD-01.md) | SCR-AUD-01 (later slice) | GET /shipments/{id}/expected-fee | ENT-RATE-VERSION (foundation rate_cards), ENT-SHIPMENT | — | AC-AUD-01-01…06 (Slice A1) | EPIC-AUDIT |
| FEAT-AUD-06  | —          | BR-AUD-02, BR-AUD-05, D1–D10 (FEAT-AUD-06.md) | SCR-AUD-01 (Slice B) | POST /carrier-statements/imports/{id}/late-delivery-findings | ENT-FINDING (late_delivery_findings), ENT-TRACK-EVENT | — | AC-AUD-06-01…05 (Slice A1) | EPIC-AUDIT |
| FEAT-TRK-04  | —          | BR-TRK-01, BR-TRK-03, D1–D10 (FEAT-TRK-04.md) | SCR-TRACK-01, SCR-SHIP-01 (Slice B) | GET /shipments/{id}/tracking; GET /tracking/waybills/{waybill}, GET /shipments/{id}/tracking/events (Slice A2) | ENT-TRACK-EVENT, ENT-SHIPMENT | ST-SHIPMENT | AC-TRK-04-01…05 (Slice A1); AC-TRK-04-06…08 (Slice A2) | EPIC-TRACK |
| FEAT-CLM-02  | —          | BR-CLM-02, D1–D6 (FEAT-CLM-02.md) | SCR-CASE-01 (Slice B) | GET /claims/{id}/evidence | ENT-CLAIM | — | AC-CLM-02-01…06 (Slice A1) | EPIC-CLAIM |
| FEAT-CLM-03  | —          | BR-CLM-02, D1–D8 (FEAT-CLM-03.md) | SCR-CASE-01 (Slice B) | POST /claims/{id}/submit | ENT-CLAIM | ST-CASE | AC-CLM-03-01…07 (Slice A1) | EPIC-CLAIM |
| FEAT-LBL-01  | UC-SHIP-04 | BR-LBL-01, D1–D8 (FEAT-LBL-01.md) | SCR-LABEL-01 (Slice B) | GET /shipments/{id}/label | ENT-SHIPMENT | ST-SHIPMENT | AC-LBL-01-01…05 (Slice A1) | EPIC-SHIP |
| FEAT-LBL-02  | UC-SHIP-04 | BR-LBL-01, D1–D6 (FEAT-LBL-02.md) | SCR-LABEL-01 (Slice B) | POST /shipments/labels/print | ENT-SHIPMENT, shipment_label_prints | ST-SHIPMENT | AC-LBL-02-01…05 (Slice A1) | EPIC-SHIP |
| FEAT-COD-01  | —          | DEC-009 | Ledger screen (Slice B) | GET /cod-ledger | ENT-SHIPMENT, ENT-CARRIER-STATEMENT | — | AC-COD-01-01…06 (Slice A1) | EPIC-MONEY |
| FEAT-RET-05  | UC-RET-01  | D1–D10 (FEAT-RET-05.md) | SCR-RET-01 (Slice B) | GET /returns/{return_id}/custody, POST /returns/{return_id}/custody/handovers | ENT-RETURN-CUSTODY-EVENT | — | AC-RET-05-01…10 (Slice A1) | EPIC-RETURN |
| FEAT-DASH-04 | —          | DEC-009, BR-BAT-01, BR-BNK-04, D1–D8 (FEAT-DASH-04.md) | SCR-BATCH-01 (Slice B) | GET /cod-ledger/dashboard | ENT-SHIPMENT, ENT-CARRIER-STATEMENT | — | AC-DASH-04-01…06 (Slice A1) | EPIC-MONEY |
| FEAT-QTE-02  | UC-SHIP-01 | BR-QTE-01, BR-QTE-03, BR-SEL-01, D1–D7 (FEAT-QTE-02.md) | SCR-QUOTE-01 (Slice B) | — (A1 is a domain module; live-quote options in Slice A2) | ENT-QUOTE, ENT-FEE-COMPONENT | ST-QUOTE | AC-QTE-02-01…05 (Slice A1) | EPIC-QUOTE |
| FEAT-RATE-01 | UC-RATE-01 | BR-RATE-02, D1–D8 (FEAT-RATE-01.md) | SCR-RATE-01 (Slice B) | GET /rate-contract-documents, GET /rate-contract-documents/{id}, POST /rate-contract-documents | ENT-CONTRACT-DOCUMENT | — | AC-RATE-01-01…08 (Slice A1) | EPIC-RULE |
| FEAT-BAT-01  | UC-AUD-01  | BR-BAT-01, D1–D9 (FEAT-BAT-01.md) | SCR-BATCH-01 (later slice) | GET /audit-periods, POST /audit-periods | ENT-AUDIT-PERIOD | — | AC-BAT-01-01…06 (Slice A1) | EPIC-MONEY |
| FEAT-BAT-02  | UC-AUD-01  | BR-BAT-01, D1–D9 (FEAT-BAT-02.md) | SCR-BATCH-01 (later slice) | GET/POST /audit-periods/{id}/settlement-batches, POST …/{batchId}/carrier-transfer, POST …/{batchId}/bank-match | ENT-SETTLEMENT-BATCH | — | AC-BAT-02-01…06 (Slice A1) | EPIC-MONEY |
| FEAT-BAT-03  | UC-AUD-01  | D1–D8 (FEAT-BAT-03.md) | SCR-BATCH-01 (later slice) | POST /audit-periods/{id}/close, POST /audit-periods/{id}/reopen | ENT-AUDIT-PERIOD | — | AC-BAT-03-01…04 (Slice A1) | EPIC-MONEY |
| FEAT-ADM-01  | —          | BR-CAR-01, BR-CAR-09, D1–D6 (FEAT-ADM-01.md) | Reference config (Slice B) | GET /admin/carrier-catalog/revisions | ENT-CARRIER, ENT-CARRIER-SERVICE, ENT-CANONICAL-STATUS, ENT-FEE-COMPONENT, ENT-CATALOG-COMPATIBILITY-MAPPING | — | AC-ADM-01-01…06 (Slice A1) | EPIC-REPORT |
| FEAT-QTE-03  | UC-SHIP-01 | BR-QTE-01, BR-QTE-03, D1–D9 (FEAT-QTE-03.md) | — (A1 has no screen) | — (A1 is a persistence module; selection route in Slice A2) | ENT-QUOTE | ST-QUOTE | AC-QTE-03-01…07 (Slice A1) | EPIC-QUOTE |
| FEAT-ADM-02  | —          | D1–D11 (FEAT-ADM-02.md) | Job/queue `/admin/jobs` (Slice B) | GET /admin/jobs/outbox-events; POST /admin/jobs/outbox-events/{id}/requeue, /discard | ENT-OUTBOX-EVENT, audit_logs | — | AC-ADM-02-01…06 (Slice A1); AC-ADM-02-07, 09, 10 (Slice A2); AC-ADM-02-08 (Slice B) | EPIC-REPORT |
| FEAT-ADM-03  | —          | D1–D10 (FEAT-ADM-03.md) | SCR-AUDIT-01 (Slice B, /admin/audit) | GET /audit-logs | ENT-AUDIT-EVENT | — | AC-ADM-03-01…09 (Slice A1), AC-ADM-03-10…15 (Slice A2), AC-ADM-03-16 (Slice B, stubbed transport) | EPIC-REPORT |
| FEAT-AVL-02  | UC-SHIP-01 | BR-AVL-02, D1–D8 (FEAT-AVL-02.md) | SCR-QUOTE-01 (Slice B, standalone panel at /shipments/drafts/{id}/recovery) | GET /shipment-drafts/{id}/recovery | ENT-SHIPMENT-DRAFT | ST-QUOTE | AC-AVL-02-01…06 (Slice A1), AC-AVL-02-08 (Slice B, stubbed transport) | EPIC-QUOTE |
| FEAT-BIL-02  | —          | BR-BIL-01, BR-BIL-03, DEC-012, D1–D8 (FEAT-BIL-02.md) | SCR-BILL-01 (Slice B) | GET /billing/usage-statement | ENT-BILLING-EVENT, ENT-BILLING-ADJUSTMENT | — | AC-BIL-02-01…04 (Slice A1) | EPIC-REPORT |
| FEAT-SHP-04  | UC-SHIP-03 | BR-SHP-01, D1–D9 (FEAT-SHP-04.md) | SCR-SHIP-01 (Slice B) | POST /shipment-drafts/{id}/waybill-link | ENT-SHIPMENT-DRAFT, ENT-SHIPMENT, ENT-SHIPMENT-WAYBILL-LINK, AuditLog | ST-SHIPMENT | AC-SHP-04-01…05 (Slice A1) | EPIC-SHIP |
| FEAT-BIL-01  | —          | BR-BIL-01, BR-BIL-02, BR-BIL-03, DEC-012 | SCR-BILL-01 (FEAT-BIL-02) | POST /billing/carrier-statements/{id}/billable-events | ENT-BILLING-EVENT, ENT-CARRIER-STATEMENT | — | AC-BIL-01-01…06 (Slice A1) | EPIC-REPORT |
| FEAT-EXC-02  | —          | BR-EXC-01, D1–D7 (FEAT-EXC-02.md) | SCR-EXC-01 (Slice B) | GET /exceptions | ENT-OPERATIONAL-EXCEPTION | — | AC-EXC-02-01…05 (Slice A1) | EPIC-TRACK |
| FEAT-CLM-04  | —          | BR-CAS-02, D1–D8 (FEAT-CLM-04.md) | SCR-CASE-01 (Slice B) | POST /claims/{id}/tracking-events | ENT-CLAIM | ST-CASE | AC-CLM-04-01…07 (Slice A1) | EPIC-CLAIM |
| FEAT-RET-06  | UC-RET-01  | D1–D7 (FEAT-RET-06.md) | SCR-RET-01 (Slice B) | POST /returns/{return_id}/issue-cases | ENT-RETURN-RECEIPT, ENT-DISCREPANCY, ENT-ATTACHMENT | ST-RETURN | AC-RET-06-01…08 (Slice A1) | EPIC-RETURN |
| FEAT-RBAC-01-F1 | —        | BR-RBAC-01, BR-RBAC-02 | — | Every permission check (getActorPermissions, lockAndAuthorizeActor), POST /carrier-accounts errors | ENT-ROLE, ENT-DEVICE-SESSION | — | AC-RBAC-01-F1-01…04 | EPIC-FND |
| FEAT-RBAC-01-F2 | —        | BR-RBAC-04 | — | Every shop-scoped route resolving its actor through resolveActorFromSession (PermissionsGuard, controllers) | ENT-USER, ENT-DEVICE-SESSION | — | AC-RBAC-01-F2-01…03 | EPIC-FND |
| FEAT-MIS-01  | —          | BR-MIS-01, D1–D7 (FEAT-MIS-01.md) | SCR-AUD-01 (Slice B) | — (A1 is a domain module; missing statement list in Slice A2) | ENT-SHIPMENT, ENT-CARRIER-STATEMENT | — | AC-MIS-01-01…05 (Slice A1) | EPIC-MONEY |
| FEAT-MIS-02  | —          | BR-MIS-01, D1–D8 (FEAT-MIS-02.md) | SCR-AUD-01 (Slice B) | — (A1 is the re-evaluation engine and history store; routes in Slice A2) | ENT-SHIPMENT, ENT-CARRIER-STATEMENT | — | AC-MIS-02-01…06 (Slice A1) | EPIC-MONEY |
| FEAT-SHP-06  | —          | BR-SHP-01, BR-IDEM-01, D1–D10 (FEAT-SHP-06.md) | SCR-SHIP-01 (Slice B) | POST /shipments/{id}/cancel (cancelShipment) | ENT-SHIPMENT, shipment_cancel_requests | ST-SHIPMENT | AC-SHP-06-01 .. AC-SHP-06-08 | EPIC-SHIP |
| FEAT-LBL-03  | UC-SHIP-04 | BR-LBL-01, D1–D7 (FEAT-LBL-03.md) | — (read rule for SCR-LABEL-01 via FEAT-LBL-01/02) | — (no new route; void written by cancelShipment) | ENT-LABEL, shipment_label_voids | ST-SHIPMENT | AC-LBL-03-01 .. AC-LBL-03-06 | EPIC-SHIP |

The complete matrix is expanded as use cases, APIs and tests are implemented. New CORE feature IDs cannot be merged without a traceability row.
