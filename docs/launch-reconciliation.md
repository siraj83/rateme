# Rate Me release reconciliation

## Release inputs

- Production checkout HEAD `2ecf882`, with staged, unstaged and untracked source inventoried separately.
- GitHub `main` at `16daf88` and reviewed `launch/readiness` at `5a86fc5`.
- Review this branch as a stacked PR targeting `launch/readiness`. Keep the existing launch PR in draft.

A private backup was restored to a separate directory and all 49 inventoried source files matched byte for byte. The private backup keeps staged and unstaged patches separately. Production environment files, ignored uploads, dependency trees and database data are outside the source backup and release tree. The untracked Landing backup stays private.

## Reconciliation

- Baseline already contained the dashboard split for products, branches, reviews, navigation and QR, the Landing implementation and the current route/view structure. Compare worker source and Git revisions without relying on unpublished commit ancestry.
- Carried forward venue-facing pending/expired subscription messages, the missing admin pending option and meaningful API errors in upload and product editing.
- Retained atomic payment/refund/renewal, reviewed trial default and RLS. Earlier production variants used different payment, trial and review rules. Keep the reviewed behavior and its SQL backstops.
- Kept static serving scoped to assets and preserved verified TLS and database readiness. Old production static-root serving, broad CORS and rollback of reviewed auth were excluded. Image cleanup now validates the storage origin, tenant and object name.
- The private comparison inventory is generated from normalized source bytes across the restored source copy and both Git revisions. It contains paths and classifications only.

## Production gate and rollback

1. Obtain an explicit go/no-go and review the exact Git tree against this reconciliation. Confirm the approved release artifact reflects the operator's remaining production-only changes. Inventory application settings separately through the authorized operator and verify HTTPS, the trusted proxy boundary, the configured canonical `APP_ORIGIN`, a strong server-only CSRF signing secret, and the authorized Storage bucket configuration.
2. Take a database backup and preserve the exact running application artifact and process configuration. Verify restoration into a disposable database. Recheck TLS and app-role grants on staging using the exact candidate. Prove Storage upload and old-image cleanup against a dedicated synthetic bucket before approving production.
3. In the approved maintenance window apply missing reviewed migrations in order with the migration owner. Apply 003 before switching the app. Confirm the runtime can use the sessions table under RLS, and cannot change the schema. Use the readiness probe plus behavioral login and payment smoke tests. Existing clients sign in again to obtain cookie sessions.
4. Switch the application only after approval. Watch login/CSRF status codes, renewal replays, public review submission and upload errors. Expired session rows can be removed by the authorized database owner on a scheduled maintenance cadence. Treat runtime DB credentials as server-only; arbitrary backend SQL can forge custom GUC context.
5. To roll back, pause payment and review writes, capture the post-cutover ledger and review state, then switch back to the prior known-good compatible application artifact. Preserve the additive sessions table and financial ledger. Reconcile post-cutover operations before any database restore and before resuming writes. Rotate the staging or production credential if exposure is suspected through the respective environment owner.
