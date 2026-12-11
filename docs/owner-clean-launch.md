# Owner checklist for the Clean Launch

Use the [production cutover runbook](production-cutover-runbook.md) as the execution procedure and the [invoice worker review](invoice-worker-review.md) for the proposed reverse proxy and PM2 configuration. These documents apply after explicit cutover authorization.

| Scope | Action at the approved cutover |
| --- | --- |
| Preserve | Platform administrator accounts, plans and prices, plan features, platform settings and branding, Storage configuration and current object bytes, operational configuration and security settings. |
| Exclude from the commercial starting dataset | The approved inventory of synthetic restaurants and dependent accounts, branches, products, reviews, subscriptions, payment activity and phone verification fixtures. Compare the inventory and test referential integrity. Any unclassified row stops cleanup. |
| Recover | Save the full database, custom roles and ACLs without password hashes, Storage object bytes and inventory, the live app tree including local changes, PM2 and Nginx configuration. Keep sensitive configuration in encrypted private custody. |

## Owner actions

1. Authorize the exact tested SHA, synthetic cleanup inventory and cutover window. Keep general writes closed until the runbook checks pass.
2. Take custody of the encrypted recovery checkpoint on your device before any migration or cleanup. Replace the SSH alias and checkpoint placeholders with their approved values. Run these commands in a terminal on your device.

   ```sh
   umask 077
   checkpoint="$HOME/rateme-cutover-recovery"
   source_root='OWNER_SSH_ALIAS:/absolute/private/checkpoint'
   mkdir -p "$checkpoint/evidence"
   scp -pr "$source_root/archive" "$checkpoint/"
   scp -p "$source_root/evidence/archive-sha256.txt" "$checkpoint/evidence/"
   (cd "$checkpoint" && sha256sum -c evidence/archive-sha256.txt)
   ```

   On macOS use `shasum -a 256 -c evidence/archive-sha256.txt` from the checkpoint directory. Verify the server SSH host key through your approved channel. Keep the decryption key and credentials in separate secure custody. Stop if a file or checksum is missing or if an isolated restore cannot reproduce the source inventory and fingerprints.
3. Authorize resumption only after the cutover checks pass. Use separate PostgreSQL identities for Runtime, Migrator, Operator and Reviewer, strict certificate and hostname verification, and the approved HTTPS origin. The isolated synthetic reviewer rehearsal only covers fixtures. Future real financial transactions require independent human review.

## Gates for the operator

- Apply migrations 001–005 in order, after writes are closed and in-flight work has drained. Verify role grants, RLS, the migration ledger and the frozen state.
- Review Nginx and PM2 candidate files before installation. Bind API and invoice worker to loopback, verify HTTPS and HSTS, and verify external clients cannot reach Express directly. Enable invoices only on the single designated worker. Keep 850 MiB of memory headroom, four waiting requests, a 24 s queue timeout, a 12 s render timeout, Chromium Sandbox and a 45 s Nginx upstream read timeout.
- Run the scoped acceptance in the cutover runbook. Verify freeze, tenant boundaries, login, reviews, payment idempotency, invoices, resource-pressure refusal and health. Monitor RAM, CPU, swap, OOM and invoice 503/504. Avoid backup and invoice rendering overlap.
- If a gate fails, keep writes closed, preserve logs and reconcile the existing ledger. Deploy a verified, schema-compatible forward fix. Use the encrypted checkpoint to rehearse recovery in isolation and compare fingerprints. Never overwrite post-migration writes with an older snapshot.

### Copy and verify the checkpoint on Windows

Run in PowerShell on the owner's device. Fill in the SSH alias and the absolute private checkpoint directory issued during the authorized cutover. Use a new local directory for each checkpoint and confirm the SSH host key through the approved channel.

```powershell
$ErrorActionPreference = 'Stop'
$Source = 'OWNER_SSH_ALIAS:/absolute/private/checkpoint'
$Destination = Join-Path $HOME ('rateme-cutover-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path (Join-Path $Destination 'evidence') | Out-Null

scp -pr "${Source}/archive" $Destination
if ($LASTEXITCODE -ne 0) { throw 'Archive transfer failed' }
scp -p "${Source}/evidence/archive-sha256.txt" (Join-Path $Destination 'evidence')
if ($LASTEXITCODE -ne 0) { throw 'Manifest transfer failed' }

$Verified = @{}
Get-Content -LiteralPath (Join-Path $Destination 'evidence/archive-sha256.txt') | ForEach-Object {
    if ($_ -notmatch '^([a-fA-F0-9]{64}) [ *](archive/[a-zA-Z0-9._-]+\.gpg)$') {
        throw 'Unexpected checksum manifest entry'
    }
    $Expected = $Matches[1]
    $Relative = $Matches[2]
    if ($Verified.ContainsKey($Relative)) { throw "Duplicate manifest entry: $Relative" }
    $File = Join-Path $Destination $Relative
    $Hash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
    if ($Hash -ine $Expected) { throw "Checksum mismatch: $Relative" }
    $Verified[$Relative] = $true
    Write-Host "Verified $Relative"
}
$Required = @('app-pm2.tar.gz.gpg', 'db.gpg', 'nginx.tar.gz.gpg', 'roles.gpg', 'schema-acl.gpg', 'storage.gpg')
foreach ($Name in $Required) {
    if (-not $Verified.ContainsKey("archive/$Name")) { throw "Missing archive: $Name" }
}
```

Keep the decryption key separate. Confirm an isolated restore before migration or cleanup.
