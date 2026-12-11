# Rate Me write freeze

This is a rehearsable cutover procedure. Production execution requires separate approval. Apply migration 005 after 001–004. A newly installed gate is frozen. Reapplying 005 preserves its state. If a disposable environment already applied the earlier draft of 005, close ingress, commit a freeze, and explicitly reapply the reviewed 005 before accepting the environment. The existing version marker alone does not prove that the revised functions are installed.

## Coverage

The PostgreSQL guard applies to INSERT, UPDATE, DELETE and TRUNCATE on reviews, subscriptions, the payment ledger and subscription activity. Foreign-key updates and deletes affecting those tables also run the guard. Express checks the gate on review submission, subscription change (including confirmation, renewal and refund), restaurant registration, and product or branch deletion. The database enforces the gate on the statement itself. A registration blocked during its transaction rolls back its restaurant, branch, user and trial inserts. Read-only requests and sessions can remain available. **A green health check does not establish that writes are open.**

All instances share the PostgreSQL state. Writers take a shared transaction advisory lock. A freeze queues for an exclusive lock, rejects new writers while admitted transactions drain, and takes effect durably when the operator transaction commits. Failed gate access returns HTTP 503 with `WRITE_FROZEN` on the covered HTTP paths. Retry with the same review request ID or payment reference after reopening. A timeout waiting for freeze is a failed cutover step. Keep the ingress stop in place and investigate transactions before retrying.

App credentials must be non-owner, non-BYPASSRLS, and unable to assume the migration role or alter triggers. The application group can check the gate and cannot change it or run the approval, repair or resumption functions. PostgreSQL owners and superusers can alter database enforcement, so use separate restricted runtime and operator credentials. The function owner must have full visibility into the subscription, ledger and activity tables.

## Operator sequence

1. Stop write ingress and any legacy workers before applying 005. Keep the old artifact out of service after 001–005. For an already installed gate, call `SELECT rateme_access.freeze_writes()` and commit it in a dedicated transaction with an operator-approved timeout. Verify that a different session sees a frozen gate and that the candidate rejects writes. Keep reads available if healthy.
2. Capture and compare review identifiers and counts, active subscription state and the full reference history against the approved checkpoint and independent payment or receipt source. Preserve references from both old and new activity snapshots. Resolve uncertainty about a payment reference, subscription, plan or operation before continuing.
3. For each vetted historical reference absent from the ledger, use the owner-only `rateme_access.import_legacy_payment(reference, subscription_id, action, plan_id)` with parameters. This requires a committed freeze and matching paid/refunded activity evidence. It inserts only the ledger row, leaves the gate frozen, and refuses conflicting rows. Independently attest whether the operation was a confirmation or renewal when legacy activity lacks that distinction. A missing activity entry or unexplained conflict requires a separately reviewed correction. Do not disable the guard.
4. Prepare two JSON arrays from the independently verified manifests and call `SELECT rateme_access.resume_writes($1::jsonb, $2::jsonb)` in a separate transaction. The first array contains **every** ledger reference with `payment_reference`, `subscription_id`, `action`, and `plan_id`. The second contains one expected record per current subscription with a reference or paid/refunded status, with `subscription_id`, `payment_reference`, `plan_id`, `status`, `payment_status`, `starts_at`, and `ends_at`. Use PostgreSQL JSON timestamp shapes and retain explicit nulls. A database export can help compare records, but it cannot independently attest their accuracy. A separate human reviewer must verify external receipts or the finance reconciliation record and archive it privately. Give their distinct database login only `USAGE` on `rateme_access` and `EXECUTE` on `approve_write_reconciliation(jsonb,jsonb,text,text)`. Have that reviewer call the function with the exact two arrays, the external evidence SHA-256 and a private case identifier. Store the evidence outside GitHub. SQL binds the approval to the database login, the exact arrays and the committed freeze epoch. It cannot authenticate the external source itself. The resumption operator must use a different login and pass the exact arrays in the same order. A fresh freeze requires fresh approval. The procedure atomically compares both manifests and cross-checks current and historical references and the latest recorded payment status. Any mismatch leaves the gate closed.
5. Keep public write ingress closed until a controlled probe confirms readiness and verifies that replay of a previously accepted review or renewal does not create a second row or extend the subscription. Freeze again if probes fail. Resume ingress only after reconciliation and review. Preserve additive migrations and all post-cutover records if the application must be restarted.

The integration suite covers a synthetic legacy confirm/renewal, missing and conflicting references, reopening after exact reconciliation, pending freeze and admitted drain, cross-process HTTP, runtime credential failure, historical review and payment replay, and loss of gate state. The fixture alone cannot establish that real historical references are complete.


## Staging acceptance

Use only an approved disposable synthetic project and an empty scratch database named `rateme_test`. Never point the automated suite at a shared project: it creates fixture tables and roles, changes fixture grants, terminates connections and tests loss of the gate row. Expose the direct scratch endpoint and transaction pooler through isolated loopback listeners. The suite uses the direct endpoint for setup and reconciliation and the transaction pooler for both Express instances and the limited role. The local pooler test uses the parameter `TEST_PGBOUNCER_PORT`.

```sh
npm ci
# Supply TEST_DATABASE_URL through the private environment of a disposable runner.
# Use the direct loopback fixture URL; the runtime host is unchanged.
TEST_PGBOUNCER_PORT=6432 npm test
npm audit --json
npm audit --omit=dev --json
```

For hosted Supabase acceptance, use the provider's verified TLS settings and its actual pooler username format. The local fault-injection suite expects direct PostgreSQL fixture administration and a synthetic loopback pooler. Run destructive fault injection only on a disposable cluster that explicitly supports it. On hosted Staging, run the two instances with the approved restricted runtime credentials, verify TLS and transaction-local context, suspend the synthetic write ingress, and use separate operator and reviewer logins. Record HTTP 503/200, preserved review and payment counts, exact retry results, and cookie/CSRF/tenant isolation. Keep raw manifests private.
