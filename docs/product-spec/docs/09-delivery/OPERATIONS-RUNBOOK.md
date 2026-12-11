# Operations Runbook

## Carrier outage

1. Confirm affected carrier/account/capability.
2. Open circuit for failing capability.
3. Preserve partial results and mark UNKNOWN_ERROR.
4. Notify affected operators with manual fallback.
5. Do not disable healthy carriers.
6. Reprobe in half-open mode and close incident with timeline.

## Shipment create outcome unknown

1. Freeze further create attempts for source order/account.
2. Query by client reference/approved lookup.
3. Poll within bounded reconciliation window.
4. If found, link waybill and mark command succeeded.
5. If proven not found, permit retry with same lineage under policy.
6. If still unknown, create manual work item; never blind retry.

## Duplicate waybill suspected

1. Stop label/pickup.
2. Compare command/idempotency and remote references.
3. Identify operationally valid waybill.
4. Cancel duplicate only if carrier state/capability safely allows.
5. Invalidate label and audit correction.
6. Add regression fixture/root-cause action.

## Webhook backlog

1. Check queue depth, oldest age and verification failures.
2. Scale/fix workers without clearing durable messages.
3. Deduplicate/replay idempotently.
4. Run tracking polling reconciliation.
5. Report affected freshness window.

## Import blocked

1. Review blocking header/key/control errors.
2. Download row issue report.
3. Correct source/mapping and upload new revision.
4. Promote only after validation.
5. Never edit promoted raw rows.

## Audit invariant failure

1. Mark run failed/non-official.
2. Preserve snapshot/log.
3. Compare detail and summary/rule version.
4. Fix code/rule through approved change.
5. Rerun as new run; never overwrite.

## Bank allocation correction

1. Lock affected transaction/batches.
2. Reverse/correct allocations with reason and approver.
3. Recompute independent batch bank statuses.
4. Update received/recovery evidence without rewriting case history.

## Security/privacy incident

1. Contain access/token and preserve evidence.
2. Identify tenant/data scope.
3. Rotate affected secrets.
4. Follow notification/legal policy.
5. Correct, test and document root cause.


## Money-table row security rollout (self-hosted PostgreSQL)

Default: `DB_RLS_MODE=off` in the API. The migration stages predicates but does not
create roles, enable row security on the money tables, or change existing grants.
The orders pilot is independent. Deploy and verify the current API/worker in off mode first.
Use the same procedure on a disposable staging copy with two tenants before production.
If the original draft migration was already applied to a shared DB, stop and use a
forward corrective migration instead of rewriting deployed migration history.

### Switch to audit

1. Take a verified backup and record the current API/worker config revisions and readiness.
   Ensure you can restore the existing single-role DSNs from the secret store. Confirm the
   database you target and its app schema (the commands below assume `public`). Drain API
   traffic and stop all API/worker replicas, scheduled writers and pooler sessions using
   the old credentials. Do not mix off-mode API writers with active database policies.
2. On the database host, as the DBA, use a service alias for the application database
   (no password in the command or repository). From the checked-out release:
   ```sh
   PGOPTIONS='-c search_path=public -c shipde.money_rollout_mode=audit' \
     psql -X -v ON_ERROR_STOP=1 'service=shipde_dba' -f infra/prod/db/rls-roles.sql
   ```
   This transaction either attaches all audit policies or none. Provision distinct credentials
   through the secret store for `shipde_money_api`, `shipde_money_operator`, and the trusted
   `shipde_money_worker`. Enable LOGIN with the DBA's credential workflow; new roles are
   deliberately NOLOGIN with no password. Keep table ownership and migration credentials separate.
   Verify the grants and authentication settings on all three logins. Do not grant
   `shipde_money_bypass` to the API login. Check the [timeout budget](../../../../infra/prod/hardening/timeout-budget.md) for role/session limits.
3. Set API `DATABASE_URL` to the API login and `MONEY_RLS_OPERATOR_DATABASE_URL` to the
   separate operator login in `/etc/shipde/api.env`, with `DB_RLS_MODE=audit`. Set the worker's
   `DATABASE_URL` in `/etc/shipde/worker.env` to its own login. Start all instances and
   verify `/health/ready` before opening traffic. Check COD/bank paths as two distinct
   tenants, the authorized finance operations, and the missing-statement sweep and worker.
4. Check PostgreSQL server logs for `shipde_money_rls_would_deny`. The audit policy allows
   the operation but logs when a candidate fails the tenant predicate, at most once per
   transaction and without tenant IDs, amounts or credentials. The planner may evaluate
   candidates later eliminated by other predicates. Treat this as a signal to investigate,
   not an exact count of affected requests or rows; exercise unscoped and cross-shop
   negatives with controlled fixtures. Audit is not an isolation boundary.

### Switch to enforce or roll back

1. **Enforce:** Once staging and the audit window are clean, drain/stop the same
   consumers as above. Rerun the DBA command with `shipde.money_rollout_mode=enforce`.
   Set API `DB_RLS_MODE=enforce`, leaving the separated credentials unchanged. Start all
   replicas; require readiness and two-tenant positive/negative money checks before serving
   traffic. A failure requires investigation or rollback, not an elevated tenant login.
2. **Roll back to audit:** Drain/stop again, run the DBA command with mode `audit`,
   set `DB_RLS_MODE=audit`, and recheck readiness and results before restoring traffic.
3. **Roll back to the legacy deployment:** Drain/stop again; run the DBA command with
   `shipde.money_rollout_mode=off`. This disables RLS only on the money tables and does not
   remove the migration or data. Restore the prior API and worker DSNs, set API
   `DB_RLS_MODE=off`, and remove the operator DSN from the API environment. Restart,
   verify legacy readiness and money reads/writes, then reopen traffic. Retire unused
   credentials separately. Do not change ownership or grant PostgreSQL BYPASSRLS to recover.
4. When an active deployment adds tables requiring runtime access, refresh the
   grants with the script in the same active mode before using them. Run migrations with
   the approved owner/DBA connection, never a runtime DSN; any data migration touching
   forced-RLS tables needs a reviewed maintenance identity and staging rehearsal.
